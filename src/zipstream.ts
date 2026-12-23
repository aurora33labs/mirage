// Zip en streaming (fflate Zip + ZipDeflate/ZipPassThrough) de una carpeta, sin cargar el archivo entero en memoria.
// Respeta la contrapresión del cliente: no lee más archivos mientras la cola del ReadableStream esté llena.
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

// Formatos ya comprimidos: se guardan tal cual (deflate no ganaría nada y cuesta CPU).
const STORE_EXT = /\.(png|jpe?g|gif|webp|avif|zip|gz|br|mp4|webm|mov|mp3|m4a|ogg|woff2?|pdf)$/i;

async function listFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw e;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) out.push(p);
    }
  }
  await walk(root);
  return out.sort();
}

/** ReadableStream con el zip de `root` (rutas relativas a root, separadas por '/'). */
export function zipDirStream(root: string): ReadableStream<Uint8Array> {
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  let wake: (() => void) | null = null;
  let cancelled = false;
  const room = async () => {
    while (!cancelled && (ctrl.desiredSize ?? 1) <= 0) await new Promise<void>((r) => (wake = r));
  };
  const signal = () => {
    const w = wake;
    wake = null;
    w?.();
  };

  async function produce(): Promise<void> {
    const zip = new Zip((err, chunk, final) => {
      if (cancelled) return;
      if (err) {
        cancelled = true;
        ctrl.error(err);
        return;
      }
      ctrl.enqueue(chunk);
      if (final) ctrl.close();
    });
    for (const file of await listFiles(root)) {
      if (cancelled) return;
      let st;
      try {
        st = await stat(file);
      } catch {
        continue; // borrado entre medias (re-publicación concurrente)
      }
      const name = relative(root, file).split(sep).join('/');
      const entry = STORE_EXT.test(name) ? new ZipPassThrough(name) : new ZipDeflate(name, { level: 6 });
      entry.mtime = st.mtime;
      zip.add(entry);
      try {
        for await (const chunk of createReadStream(file, { highWaterMark: 64 * 1024 })) {
          if (cancelled) return;
          entry.push(chunk as Uint8Array, false);
          await room();
        }
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
      entry.push(new Uint8Array(0), true);
    }
    zip.end();
  }

  return new ReadableStream<Uint8Array>(
    {
      start(c) {
        ctrl = c;
        produce().catch((e) => {
          if (cancelled) return;
          cancelled = true;
          console.error('[zip]', e);
          ctrl.error(e);
        });
      },
      pull() {
        signal();
      },
      cancel() {
        cancelled = true;
        signal();
      },
    },
    { highWaterMark: 8 },
  );
}
