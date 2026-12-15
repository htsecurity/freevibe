// Private IPC with the desktop process. No login material in arguments, on stdout or in a file.
import { desktopWorkspace } from "./dist/web/desktop.js";
import { randomUUID } from "node:crypto";
import { parse as parseToml } from "smol-toml";
if (!process.send || !process.connected) process.exit(1);
let picker, confirm, stopping = false;
function send(message) {
  if (process.connected) process.send(message, () => {});
}
function done(value = { cancelled:true }) {
  const request = picker;
  picker = undefined;
  request?.complete(value);
}
const running = desktopWorkspace({
  lang: process.env.FREEVIBE_UI_LANGUAGE === "en" ? "en" : "es",
  picker: {
    parseToml,
    async confirmServer(file,args,lang) {
      if (confirm || stopping) return false;
      const {promise,resolve}=Promise.withResolvers();
      const id=randomUUID();
      const timer=setTimeout(()=>resolve(false),90000);
      confirm={id,resolve};
      try {
        send({ kind:"server-confirm", file,args,lang,id });
        return await promise;
      } finally {clearTimeout(timer);confirm=undefined;}
    },
    pick(lang) {
      if (!picker) {
        const { promise, resolve } = Promise.withResolvers();
        picker = { id:randomUUID(), promise, complete:resolve };
        send({ kind:"folder", lang, id:picker.id });
      }
      return picker.promise;
    }
  },
  shutdown: () => send({ kind:"quit" }),
});
const stop = async () => {
  if (stopping) return;
  stopping = true;
  confirm?.resolve(false);
  done();
  const watchdog = setTimeout(() => process.exit(1), 14000);
  watchdog.unref();
  try { await (await running).close(); process.exit(0); }
  catch { process.exit(1); }
};
process.on("disconnect",stop);
process.on("SIGTERM",stop);
process.on("SIGINT",stop);
process.on("message",async m => {
  if (m?.kind === "stop") void stop();
  if (m?.kind === "server-confirm" && confirm?.id === m.id) confirm?.resolve(m.allow === true);
  if (m?.kind === "folder" && picker && picker.id === m.id) done(typeof m.path === "string" && m.path ? { path:m.path } : undefined);
  if (m?.kind === "open" && !stopping) {
    const service = await running;
    send({ kind:"open", url:service.open() });
  }
});
running.then(service => {
  if (!stopping) send({ kind:"open", url:service.open() });
}, () => { send({ kind:"failed" }); process.exitCode = 1; void stop(); });
