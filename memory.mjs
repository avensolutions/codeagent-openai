import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';

// The memory tool: a folder of text files that the model sees as /memories and that outlasts /reset and the session.
// OpenAI has no memory tool of its own, so this is a function tool with the commands and behavior of the
// Anthropic memory tool (view, create, str_replace, insert, delete, rename), kept on the local disk.

const FILE_MODE = 0o600; // owner only, whatever the umask
const DIR_MODE = 0o700;
const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0; // 0 on Windows, where the symlink check below still applies
const O_NONBLOCK = constants.O_NONBLOCK ?? 0; // a FIFO fails the file check instead of blocking the open
const MAX_LINES = 999999;
const WIDTH = String(MAX_LINES).length;

export const MEMORY_COMMANDS = ['view', 'create', 'str_replace', 'insert', 'delete', 'rename'];

export const MEMORY_DESCRIPTION = 'Your persistent memory: a directory of text files at /memories that is kept across /reset and new sessions. Every path starts with /memories. Commands and the fields each one needs: view (path; a directory lists its files two levels deep, a file shows numbered lines, view_range [first, last] shows part of it, -1 as last means the end of the file); create (path, file_text; makes a new file and the directories above it, and fails if the file exists); str_replace (path, old_str, new_str; old_str must appear exactly once); insert (path, insert_line, insert_text; inserts the text after that line, 0 for the top); delete (path; a file, or a directory with everything in it); rename (old_path, new_path; renames or moves, and the destination must not exist).';

// One flat object rather than one schema per command: a function's parameters must be a single object schema.
export const MEMORY_SHAPE = {
 command: z.enum(MEMORY_COMMANDS),
 path: z.string().optional(),
 view_range: z.array(z.number().int()).length(2).optional(),
 file_text: z.string().optional(),
 old_str: z.string().optional(),
 new_str: z.string().optional(),
 insert_line: z.number().int().optional(),
 insert_text: z.string().optional(),
 old_path: z.string().optional(),
 new_path: z.string().optional(),
};
const NEEDS = {view: ['path'], create: ['path', 'file_text'], str_replace: ['path', 'old_str', 'new_str'], insert: ['path', 'insert_line', 'insert_text'], delete: ['path'], rename: ['old_path', 'new_path']};

const inside = (root, p) => p === root || p.startsWith(root + path.sep);
const exists = p => fs.lstat(p).then(() => true, e => { if (e.code === 'ENOENT') return false; throw e; });

// Writes to a temporary file and renames it into place, so a file is never left half written.
async function atomicWrite(target, content) {
 const temp = path.join(path.dirname(target), `.tmp-${process.pid}-${randomUUID()}`);
 let handle;
 try {
  handle = await fs.open(temp, 'wx', FILE_MODE);
  await handle.writeFile(content, 'utf8');
  await handle.sync();
  await handle.close();
  handle = undefined;
  await fs.rename(temp, target);
 } catch (e) {
  await handle?.close().catch(() => {});
  await fs.unlink(temp).catch(() => {});
  throw e;
 }
}

function size(bytes) {
 if (bytes === 0) return '0B';
 const i = Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024)));
 const n = bytes / 1024 ** i;
 return (n % 1 === 0 ? String(n) : n.toFixed(1)) + 'BKMG'[i];
}
const numbered = (lines, first) => lines.map((l, i) => `${String(i + first).padStart(WIDTH, ' ')}\t${l}`).join('\n');

export class MemoryStore {
 constructor(home) {
  this.home = path.resolve(home);
  this.root = path.join(this.home, 'memories');
 }

 static async init(home) {
  const store = new MemoryStore(home);
  await fs.mkdir(store.root, {recursive: true, mode: DIR_MODE});
  return store;
 }

 // Runs one command after checking that it has the fields it needs.
 async run(input) {
  const {command} = input;
  if (!MEMORY_COMMANDS.includes(command)) throw Error(`Unknown memory command: ${command}`);
  const missing = NEEDS[command].filter(k => input[k] === undefined);
  if (missing.length) throw Error(`The ${command} command needs ${missing.join(', ')}`);
  return this[command](input);
 }

 // Maps a /memories path to the disk. full is the path as named; real has symlinked folders above it resolved,
 // and both must stay inside the memory folder.
 async locate(memoryPath) {
  if (typeof memoryPath !== 'string' || !/^\/memories(\/|$)/.test(memoryPath)) throw Error(`Path must start with /memories, got: ${memoryPath}`);
  const rel = memoryPath.slice('/memories'.length).replace(/^\/+/, '');
  const full = path.resolve(this.root, rel);
  if (!inside(this.root, full)) throw Error(`Path ${memoryPath} would escape /memories directory`);
  return {full, real: await this.real(full)};
 }

 // Resolves the deepest part of target that exists, so that a symlink inside the folder cannot lead outside it.
 async real(target) {
  const root = await fs.realpath(this.root);
  let current = target;
  while (true) {
   try {
    const resolved = await fs.realpath(current);
    if (!inside(root, resolved)) throw Error('Path would escape /memories directory via symlink');
    return path.join(resolved, path.relative(current, target));
   } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    const parent = path.dirname(current);
    if (parent === current || current === this.root) return target;
    current = parent;
   }
  }
 }

 async readText(real, memoryPath) {
  let handle;
  try {
   handle = await fs.open(real, constants.O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch (e) {
   if (e.code === 'ENOENT') throw Error(`The file ${memoryPath} no longer exists (may have been deleted or renamed concurrently).`);
   if (e.code === 'ELOOP' || e.code === 'EMLINK') throw Error(`The path ${memoryPath} is a symlink`);
   throw e;
  }
  try {
   if (!(await handle.stat()).isFile()) throw Error(`The path ${memoryPath} is not a file.`);
   return await handle.readFile('utf8');
  } finally {
   await handle.close();
  }
 }

 async existingFile(memoryPath) {
  const {full, real} = await this.locate(memoryPath);
  const st = await fs.stat(real).catch(e => { if (e.code === 'ENOENT') throw Error(`The path ${memoryPath} does not exist. Please provide a valid path.`); throw e; });
  if (!st.isFile()) throw Error(`The path ${memoryPath} is not a file.`);
  return {full, real};
 }

 async view({path: memoryPath, view_range}) {
  const {real} = await this.locate(memoryPath);
  const st = await fs.lstat(real).catch(e => { if (e.code === 'ENOENT') throw Error(`The path ${memoryPath} does not exist. Please provide a valid path.`); throw e; });
  if (st.isDirectory()) {
   const items = [];
   const walk = async (dir, rel, depth) => {
    for (const name of (await fs.readdir(dir)).sort()) {
     if (name.startsWith('.') || name === 'node_modules') continue;
     const item = path.join(dir, name), itemRel = rel ? `${rel}/${name}` : name;
     let s;
     try { await this.real(item); s = await fs.stat(item); } catch { continue; }
     if (s.isDirectory()) { items.push(`${size(s.size)}\t${memoryPath}/${itemRel}/`); if (depth < 2) await walk(item, itemRel, depth + 1); }
     else if (s.isFile()) items.push(`${size(s.size)}\t${memoryPath}/${itemRel}`);
    }
   };
   await walk(real, '', 1);
   return `Here're the files and directories up to 2 levels deep in ${memoryPath}, excluding hidden items and node_modules:\n${[`${size(st.size)}\t${memoryPath}`, ...items].join('\n')}`;
  }
  if (!st.isFile()) throw Error(`Unsupported file type for ${memoryPath}`);
  const lines = (await this.readText(real, memoryPath)).split('\n');
  if (lines.length > MAX_LINES) throw Error(`File ${memoryPath} has too many lines (${lines.length}). Maximum is ${MAX_LINES.toLocaleString()} lines.`);
  let shown = lines, first = 1;
  if (view_range?.length === 2) {
   first = Math.max(1, view_range[0]);
   shown = lines.slice(first - 1, view_range[1] === -1 ? lines.length : view_range[1]);
  }
  return `Here's the content of ${memoryPath} with line numbers:\n${numbered(shown, first)}`;
 }

 async create({path: memoryPath, file_text}) {
  const {full, real} = await this.locate(memoryPath);
  if (full === this.root) throw Error('Cannot create a file in place of the /memories directory');
  await fs.mkdir(path.dirname(real), {recursive: true, mode: DIR_MODE});
  let handle;
  try {
   handle = await fs.open(real, 'wx', FILE_MODE);
   await handle.writeFile(file_text, 'utf8');
   await handle.sync();
  } catch (e) {
   if (e.code === 'EEXIST') throw Error(`File ${memoryPath} already exists`);
   throw e;
  } finally {
   await handle?.close().catch(() => {});
  }
  return `File created successfully at: ${memoryPath}`;
 }

 async str_replace({path: memoryPath, old_str, new_str}) {
  const {real} = await this.existingFile(memoryPath);
  const content = await this.readText(real, memoryPath);
  if (!old_str) throw Error('No replacement was performed, old_str is empty.');
  const count = content.split(old_str).length - 1;
  if (count === 0) throw Error(`No replacement was performed, old_str \`${old_str}\` did not appear verbatim in ${memoryPath}.`);
  if (count > 1) {
   const at = [];
   for (let i = content.indexOf(old_str); i !== -1; i = content.indexOf(old_str, i + 1)) at.push(content.slice(0, i).split('\n').length);
   throw Error(`No replacement was performed. Multiple occurrences of old_str \`${old_str}\` in lines: ${[...new Set(at)].join(', ')}. Please ensure it is unique`);
  }
  const updated = content.replace(old_str, () => new_str);
  await atomicWrite(real, updated);
  const line = content.slice(0, content.indexOf(old_str)).split('\n').length - 1;
  const lines = updated.split('\n'), from = Math.max(0, line - 2);
  return `The memory file has been edited. Here is the snippet showing the change (with line numbers):\n${numbered(lines.slice(from, Math.min(lines.length, line + 3)), from + 1)}`;
 }

 async insert({path: memoryPath, insert_line, insert_text}) {
  const {real} = await this.existingFile(memoryPath);
  const lines = (await this.readText(real, memoryPath)).split('\n');
  if (insert_line < 0 || insert_line > lines.length) throw Error(`Invalid \`insert_line\` parameter: ${insert_line}. It should be within the range of lines of the file: [0, ${lines.length}]`);
  lines.splice(insert_line, 0, insert_text.replace(/\n$/, ''));
  await atomicWrite(real, lines.join('\n'));
  return `The file ${memoryPath} has been edited.`;
 }

 async delete({path: memoryPath}) {
  const {full, real} = await this.locate(memoryPath);
  if (full === this.root) throw Error('Cannot delete the /memories directory itself');
  await fs.rm(real, {recursive: true, force: false}).catch(e => { if (e.code === 'ENOENT') throw Error(`The path ${memoryPath} does not exist`); throw e; });
  return `Successfully deleted ${memoryPath}`;
 }

 async rename({old_path, new_path}) {
  const from = await this.locate(old_path), to = await this.locate(new_path);
  if (from.full === this.root) throw Error('Cannot rename the /memories directory itself');
  if (to.full === this.root) throw Error('Cannot rename onto the /memories directory itself');
  // rename() replaces an existing file without an error, so the destination is checked first.
  if (await exists(to.real)) throw Error(`The destination ${new_path} already exists`);
  await fs.mkdir(path.dirname(to.real), {recursive: true, mode: DIR_MODE});
  await fs.rename(from.real, to.real).catch(e => { if (e.code === 'ENOENT') throw Error(`The path ${old_path} does not exist`); throw e; });
  return `Successfully renamed ${old_path} to ${new_path}`;
 }
}
