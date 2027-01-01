// scripts/agy-login-inside.sh が使う、偽の Google の宛先。出すのは偽の値だけ。/tmp/deny があるとトークンの更新を断り、/tmp/hang があると答えない
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import https from "node:https";

let issued = 0;
https
  .createServer({ key: readFileSync("/tmp/k.pem"), cert: readFileSync("/tmp/c.pem") }, (req, res) => {
    req.resume();
    req.on("end", () => {
      if (existsSync("/tmp/hang")) return;
      const path = req.url.split("?")[0];
      appendFileSync("/tmp/fake.log", `${req.method} ${req.headers.host}${path} auth=${(req.headers.authorization ?? "").slice(0, 24)}\n`);
      res.setHeader("content-type", "application/json");
      if (path.endsWith("/token")) {
        if (existsSync("/tmp/deny")) {
          res.statusCode = 400;
          return res.end(JSON.stringify({ error: "invalid_grant" }));
        }
        issued++;
        return res.end(JSON.stringify({ access_token: `FAKEACCESS${issued}`, refresh_token: `FAKEREFRESH${issued}`, expires_in: 3600, token_type: "Bearer" }));
      }
      if (path.includes("userinfo")) return res.end(JSON.stringify({ id: "1", email: "me@example.com", verified_email: true, name: "x" }));
      res.end("{}");
    });
  })
  .listen(443);
