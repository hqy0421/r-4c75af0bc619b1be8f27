import {spawn} from "node:child_process";
import {once} from "node:events";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";

const directory = await mkdtemp(join(tmpdir(), "circuitfolio-trace-browser-"));

async function until(work, name) {
  for (let i = 0; i < 120; i += 1) {
    if (await work()) return;
    await delay(75);
  }
  throw new Error("Timed out: " + name);
}

async function remote(browser) {
  let startup = "";
  browser.stderr.on("data", chunk => {startup += chunk;});
  await until(() => startup.includes("DevTools listening on"), "browser opened");
  const port = /127[.]0[.]0[.]1:(\d+)\/devtools/.exec(startup)[1];
  const tabs = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
  const socket = new WebSocket(tabs.find(item => item.type === "page").webSocketDebuggerUrl);
  await once(socket, "open");
  let next = 0;
  const handlers = new Map();
  socket.addEventListener("message", event => {
    const reply = JSON.parse(event.data);
    handlers.get(reply.id)?.(reply);
  });
  function send(method, params = {}) {
    const id = ++next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        handlers.delete(id);
        reject(new Error("Browser request timed out: " + method));
      }, 8000);
      handlers.set(id, reply => {
        clearTimeout(timer);
        handlers.delete(id);
        if (reply.error) reject(new Error(reply.error.message));
        else resolve(reply.result);
      });
      socket.send(JSON.stringify({id, method, params}));
    });
  }
  return {
    send,
    close() {socket.close();},
    async evaluate(action, ...args) {
      const payload = "(" + action.toString() + ")(..." + JSON.stringify(args) + ")";
      const reply = await send("Runtime.evaluate", {
        expression: payload, awaitPromise: true, returnByValue: true,
      });
      if (reply.exceptionDetails) {
        throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
      }
      return reply.result.value;
    },
  };
}

async function release(child) {
  if (child && child.exitCode === null && child.signalCode === null) {
    const closed = once(child, "close");
    child.kill();
    await closed;
  }
}

let server;
let browser;
let page;
try {
  server = spawn(process.execPath, ["server/http.js"], {
    env: {...process.env, PORT: "0", HOST: "127.0.0.1", CIRCUITFOLIO_DATA: join(directory, "traces.json")},
    stdio: ["ignore", "pipe", "pipe"],
  });
  let address = "";
  server.stdout.on("data", data => {address += data;});
  await until(() => address.includes("CircuitFolio"), "service open");
  const origin = "http://127.0.0.1:" + address.trim().split(" ").at(-1);
  browser = spawn(process.env.CHROMIUM_BIN ?? "chromium", [
    "--headless", "--disable-gpu", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
    "--window-size=1280,960", "--user-data-dir=" + join(directory, "profile"), "about:blank",
  ], {stdio: ["ignore", "ignore", "pipe"]});
  page = await remote(browser);
  const run = page.evaluate;
  await page.send("Page.navigate", {url: origin + "/web/trace/index.html"});
  await until(() => run(() => Boolean(document.querySelector("#case-list select"))), "trace plan rendered");

  // 出三小题：本页、借外页、断开（几何交叉无接点）。
  await run(() => {
    document.getElementById("trace-title").value = "浏览器追踪";
    const pick = (row, slot, key) => {
      const select = row.querySelectorAll("select")[slot];
      select.value = key;
      select.dispatchEvent(new Event("change", {bubbles: true}));
    };
    const rows = () => document.querySelectorAll("#case-list .case-card");
    pick(rows()[0], 0, "send/S1/out");
    pick(rows()[0], 1, "send/P1/tap");
    document.getElementById("add-case").click();
    pick(rows()[1], 0, "send/S1/out");
    pick(rows()[1], 1, "receive/O1/in");
    document.getElementById("add-case").click();
    pick(rows()[2], 0, "send/M1/b");
    pick(rows()[2], 1, "send/S1/out");
    document.getElementById("try-trace").click();
  });
  await until(() => run(() => document.getElementById("answer-key").textContent.includes("借外页接通")),
    "answer key distinguishes routes");
  const key = await run(() => document.getElementById("answer-key").textContent);
  if (!key.includes("本页接通") || !key.includes("断开")) {
    throw new Error("Answer key must show all three route classes.");
  }
  await run(() => document.getElementById("save-trace").click());
  await until(() => run(() => !document.getElementById("record-handoff").hidden), "trace record saved");

  // 打开档案进入作答页。
  await run(() => document.querySelector('[data-view="archive"]').click());
  await until(() => run(() => Boolean(document.querySelector("#archive-list button"))), "archive listed");
  await run(() => document.querySelector("#archive-list button").click());
  await until(() => run(() => Boolean(document.querySelector("#route-choice input"))), "worksheet open");

  // 拉取保存题的标准答案，按真实逐跳在界面对题 1 作答并提交整卷。
  const recordId = await run(() =>
    document.getElementById("teacher-sheet").href.split("/records/")[1].split("/")[0]);
  const record = await (await fetch(origin + "/api/trace-desk/records/" + recordId)).json();
  await run((cases) => {
    const selectCase = number => {
      const sel = document.getElementById("grade-case");
      sel.value = String(number);
      sel.dispatchEvent(new Event("change", {bubbles: true}));
    };
    const chooseRoute = route => {
      const radio = [...document.querySelectorAll("#route-choice input")].find(r => r.value === route);
      radio.checked = true;
      radio.dispatchEvent(new Event("change", {bubbles: true}));
    };
    const fillEdges = (edges) => {
      for (const edge of edges) {
        document.getElementById("add-edge").click();
        const row = document.querySelector("#evidence-list tbody tr:last-child");
        const selects = row.querySelectorAll("select");
        selects[0].value = edge.from;
        selects[0].dispatchEvent(new Event("change", {bubbles: true}));
        selects[1].value = edge.to;
        selects[1].dispatchEvent(new Event("change", {bubbles: true}));
      }
    };
    cases.forEach((answer, index) => {
      selectCase(index + 1);
      chooseRoute(answer.route);
      if (answer.connected) fillEdges(answer.hops.map(h => ({from: h.from, to: h.to})));
    });
    document.getElementById("grade-submit").click();
  }, record.answerKey.cases);
  await until(() => run(() => document.getElementById("grade-score").textContent.includes("全部通过")),
    "fully grounded submission passes");

  // 断开题用无接点交叉蒙混，必须被判不通过。
  await run(() => {
    const sel = document.getElementById("grade-case");
    sel.value = "3";
    sel.dispatchEvent(new Event("change", {bubbles: true}));
    const open = [...document.querySelectorAll("#route-choice input")].find(r => r.value === "same-page");
    open.checked = true;
    open.dispatchEvent(new Event("change", {bubbles: true}));
    document.getElementById("add-edge").click();
    const row = document.querySelector("#evidence-list tbody tr:last-child");
    const selects = row.querySelectorAll("select");
    selects[0].value = "send/M1/b";
    selects[0].dispatchEvent(new Event("change", {bubbles: true}));
    selects[1].value = "send/S1/out";
    selects[1].dispatchEvent(new Event("change", {bubbles: true}));
    document.getElementById("grade-submit").click();
  });
  await until(() => run(() => document.getElementById("grade-score").textContent.includes("有未通过小题")),
    "contactless crossing cannot pass");
  const feedback = await run(() => document.getElementById("grade-result").textContent);
  if (!feedback.includes("相交") && !feedback.includes("断开")) {
    throw new Error("Grading must explain that a contactless crossing is not a connection.");
  }
  console.log("CircuitFolio trace browser PASS: three-route key, endpoint evidence grading and no-contact rejection.");
} catch (error) {
  if (page) console.error(await page.evaluate(() => document.body.innerText));
  throw error;
} finally {
  page?.close();
  await release(browser);
  await release(server);
  await rm(directory, {recursive: true, force: true, maxRetries: 10, retryDelay: 150});
}
