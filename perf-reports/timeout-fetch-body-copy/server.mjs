// Scratch replay server: serves recorded payloads from memory at /<name> (e.g. /gpa-10mb) for any method.
// Usage: node server.mjs <payloadDir> <port>
import { createServer } from "node:http";
import { readdirSync, readFileSync } from "node:fs";

const [dir, port] = [process.argv[2], Number(process.argv[3] ?? 0)];
const bodies = new Map();
for (const f of readdirSync(dir)) if (f.endsWith(".json")) bodies.set("/" + f.slice(0, -5), readFileSync(`${dir}/${f}`));
const srv = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    if (req.url === "/stall") { // headers + partial body, then never finishes (deadline sanity check)
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"jsonrpc":"2.0","id":1,"result":[');
      return;
    }
    const b = bodies.get(req.url);
    if (!b) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "content-length": b.length });
    res.end(b);
  });
});
srv.keepAliveTimeout = 60_000;
srv.listen(port, "127.0.0.1", () => process.send?.({ port: srv.address().port }) ?? console.log(srv.address().port));
