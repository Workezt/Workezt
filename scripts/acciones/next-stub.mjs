// Permite ejecutar las server actions reales fuera de Next: cookies y encabezados salen del «navegador» actual.
import { registerHooks } from "node:module";
import { AsyncLocalStorage } from "node:async_hooks";
import { pathToFileURL } from "node:url";

const browser = (globalThis.__browser = new AsyncLocalStorage());
globalThis.__nextStub = {
  cookies: async () => {
    const jar = browser.getStore()?.jar ?? new Map();
    return {
      get: (k) => (jar.has(k) ? { name: k, value: jar.get(k) } : undefined), getAll: () => [...jar].map(([name, value]) => ({ name, value })), has: (k) => jar.has(k),
      set: (k, v) => { if (typeof k === "object") jar.set(k.name, k.value); else jar.set(k, v); }, delete: (k) => { jar.delete(typeof k === "object" ? k.name : k); },
    };
  },
  headers: async () => new Headers({ host: "localhost:3000", "user-agent": "Simulador", "x-forwarded-for": browser.getStore()?.ip ?? "127.0.0.1", ...(browser.getStore()?.headers ?? {}) }),
  after: (fn) => { const p = Promise.resolve().then(() => (typeof fn === "function" ? fn() : fn)); (browser.getStore()?.after ?? []).push(p); p.catch(() => {}); },
};
const src = {
  "next/headers": "module.exports={cookies:globalThis.__nextStub.cookies,headers:globalThis.__nextStub.headers,draftMode:async()=>({isEnabled:false})}",
  "next/cache": "const n=()=>{};module.exports={revalidatePath:n,revalidateTag:n,updateTag:n,refresh:n,unstable_noStore:n,cacheLife:n,cacheTag:n,unstable_cache:(f)=>f}",
  "server-only": "module.exports={}",
};
registerHooks({
  resolve(spec, ctx, next) {
    if (src[spec]) return { url: `stub:${spec}`, format: "commonjs", shortCircuit: true };
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url.startsWith("stub:")) return { format: "commonjs", source: src[url.slice(5)], shortCircuit: true };
    return next(url, ctx);
  },
});
// next/server sigue siendo el real salvo after(), que fuera de Next no tiene petición
const real = await import(pathToFileURL(`${process.cwd()}/node_modules/next/server.js`).href);
Object.defineProperty(real.default ?? real, "after", { value: globalThis.__nextStub.after, configurable: true, writable: true });
