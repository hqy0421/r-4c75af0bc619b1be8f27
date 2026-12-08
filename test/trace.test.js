import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";

import {edit} from "../editor/edit.js";
import {ROUTE, traceBetween, traceNetwork} from "../topology/trace.js";
import {gradeSubmission, traceAnswerKey, traceShape, ROUTE_TEXT} from "../model/trace.js";
import {createStore} from "../server/store.js";
import {createTraceStore} from "../server/trace-store.js";
import {app} from "../server/http.js";

const seed = JSON.parse(readFileSync(new URL("../fixtures/paper-signals.json", import.meta.url), "utf8"));

function shapeOf(cases) {
  const network = traceNetwork(seed);
  return traceShape({title: "接线追踪", aim: "区分三种路", cases}, network);
}

const cases = [
  {from: "send/S1/out", to: "send/P1/tap"},        // 本页：导线串接
  {from: "send/S1/out", to: "receive/O1/in"},       // 借外页：跨页口 PULSE
  {from: "send/B1/0", to: "receive/B1/0"},          // 借外页：等宽总线别名 A1
  {from: "send/M1/b", to: "send/S1/out"},           // 断开：独立竖线与主线几何交叉无接点
  {from: "send/B3/1", to: "receive/B1/1"},          // 断开：A2 宽度不同不产生别名边
];

test("trace classifies same-page, cross-page and open pairs from real edges only", () => {
  const routes = cases.map(item => traceBetween(seed, item.from, item.to));
  assert.deepEqual(routes.map(item => item.route), [
    ROUTE.SAME_PAGE, ROUTE.CROSS_PAGE, ROUTE.CROSS_PAGE, ROUTE.OPEN, ROUTE.OPEN,
  ]);
  const samePage = routes[0];
  assert.equal(samePage.connected, true);
  assert.deepEqual(samePage.pages, ["send"]);
  assert.ok(samePage.hops.every(hop => hop.kind === "wire"));
  const viaPort = routes[1];
  assert.deepEqual(viaPort.pages, ["send", "receive"]);
  assert.ok(viaPort.hops.some(hop => hop.kind === "port" && hop.port === "PULSE"));
  const viaAlias = routes[2];
  assert.ok(viaAlias.hops.some(hop => hop.kind === "alias" && hop.alias === "A1" && hop.bit === 0));
  assert.equal(routes[3].hops.length, 0);
  assert.equal(routes[4].connected, false);
});

test("a geometric crossing stays open until an explicit wire joins the endpoints", () => {
  assert.equal(traceBetween(seed, "send/M1/b", "send/J1/tap").route, ROUTE.OPEN);
  const joined = edit(seed, {type: "connect", page: "send", wire: {
    id: "link", a: {node: "J2", pin: "tap"}, b: {node: "J1", pin: "tap"},
  }});
  const now = traceBetween(joined, "send/M1/b", "receive/O1/in");
  assert.equal(now.route, ROUTE.CROSS_PAGE);
  assert.ok(now.hops.some(hop => hop.wire === "link"));
});

test("answer key distinguishes the three routes with endpoint-grounded hops", () => {
  const key = traceAnswerKey(seed, shapeOf(cases));
  assert.equal(key.cases[0].route, ROUTE.SAME_PAGE);
  assert.equal(key.cases[1].route, ROUTE.CROSS_PAGE);
  assert.equal(key.cases[3].route, ROUTE.OPEN);
  // 每一跳都带真实端点，且首尾正好是题目引脚。
  const first = key.cases[0];
  assert.equal(first.hops[0].from, "send/S1/out");
  assert.equal(first.hops.at(-1).to, "send/P1/tap");
});

test("trace shape rejects unknown endpoints, self pairs and duplicates", () => {
  const network = traceNetwork(seed);
  assert.throws(() => traceShape({title: "x", cases: [{from: "send/GHOST/0", to: "send/P1/tap"}]}, network),
    /真实端点/);
  assert.throws(() => traceShape({title: "x", cases: [{from: "send/S1/out", to: "send/S1/out"}]}, network),
    /不能相同/);
  assert.throws(() => traceShape({title: "x", cases: [
    {from: "send/S1/out", to: "send/P1/tap"},
    {from: "send/P1/tap", to: "send/S1/out"},
  ]}, network), /重复/);
});

function correctAnswers(key) {
  return key.cases.map(answer => answer.connected
    ? {route: answer.route, edges: answer.hops.map(hop => ({from: hop.from, to: hop.to}))}
    : {route: ROUTE.OPEN, edges: []});
}

test("grading passes a fully endpoint-grounded submission", () => {
  const key = traceAnswerKey(seed, shapeOf(cases));
  const graded = gradeSubmission(key, {answers: correctAnswers(key)});
  assert.equal(graded.passed, true);
  assert.equal(graded.score, cases.length);
});

test("grading rejects an open pair answered connected with a contactless crossing edge", () => {
  const key = traceAnswerKey(seed, shapeOf(cases));
  const answers = correctAnswers(key);
  answers[3] = {route: ROUTE.SAME_PAGE, edges: [{from: "send/M1/b", to: "send/S1/out"}]};
  const result = gradeSubmission(key, {answers}).results[3];
  assert.equal(result.ok, false);
  assert.equal(result.reason, "actual-open");
});

test("grading rejects a same-name but contactless line and a chain that ends at the wrong pin", () => {
  const key = traceAnswerKey(seed, shapeOf(cases));
  // 拿另一条同名位置的线硬凑：M1/b 到 S1/out 之间没有真实边。
  const cheated = correctAnswers(key);
  cheated[0] = {route: ROUTE.SAME_PAGE, edges: [
    {from: "send/S1/out", to: "send/M1/b"},
    {from: "send/M1/b", to: "send/P1/tap"},
  ]};
  assert.equal(gradeSubmission(key, {answers: cheated}).results[0].reason, "no-contact");
  // 链断在中途，没走到指定终点。
  const short = correctAnswers(key);
  short[0] = {route: ROUTE.SAME_PAGE, edges: [{from: "send/S1/out", to: "send/J1/tap"}]};
  assert.equal(gradeSubmission(key, {answers: short}).results[0].reason, "wrong-end");
});

test("grading catches route class mistakes and broken or reused segments", () => {
  const key = traceAnswerKey(seed, shapeOf(cases));
  const wrongRoute = correctAnswers(key);
  wrongRoute[1] = {...wrongRoute[1], route: ROUTE.SAME_PAGE};
  assert.equal(gradeSubmission(key, {answers: wrongRoute}).results[1].reason, "route-mismatch");
  const broken = correctAnswers(key);
  broken[1] = {route: ROUTE.CROSS_PAGE, edges: [
    {from: "send/S1/out", to: "send/J1/tap"},
    {from: "send/P1/tap", to: "send/P1/tap"},
  ]};
  assert.equal(gradeSubmission(key, {answers: broken}).results[1].reason, "broken-chain");
  const reused = correctAnswers(key);
  reused[0] = {route: ROUTE.SAME_PAGE, edges: [
    {from: "send/S1/out", to: "send/J1/tap"},
    {from: "send/J1/tap", to: "send/S1/out"},
    {from: "send/S1/out", to: "send/J1/tap"},
    {from: "send/J1/tap", to: "send/P1/tap"},
  ]};
  assert.equal(gradeSubmission(key, {answers: reused}).results[0].reason, "reused-segment");
});

test("evidence page span must agree with the chosen route class", () => {
  // 给 S1/out 增加一条真实的借外页备用支路：经新接点、跨页口到另一页再回来，
  // 于是同一对引脚既有本页短路，也有借外页绕行，两条都是真实边组成的简单路径。
  let draft = edit(seed, {type: "add-node", page: "send", node: {
    id: "JX1", kind: "junction", label: "跨页支路接点", x: 100, y: 300,
  }});
  draft = edit(draft, {type: "add-node", page: "send", node: {
    id: "PX1", kind: "port", label: "DETOUR", x: 200, y: 300,
  }});
  draft = edit(draft, {type: "add-node", page: "receive", node: {
    id: "PX1", kind: "port", label: "DETOUR", x: 200, y: 300,
  }});
  draft = edit(draft, {type: "connect", page: "send", wire: {
    id: "dx1", a: {node: "S1", pin: "out"}, b: {node: "JX1", pin: "tap"},
  }});
  draft = edit(draft, {type: "connect", page: "send", wire: {
    id: "dx2", a: {node: "JX1", pin: "tap"}, b: {node: "PX1", pin: "tap"},
  }});
  draft = edit(draft, {type: "connect", page: "receive", wire: {
    id: "dx3", a: {node: "PX1", pin: "tap"}, b: {node: "P1", pin: "tap"},
  }});
  const network = traceNetwork(draft);
  const shape = traceShape({title: "页跨度", cases: [
    {from: "send/S1/out", to: "send/P1/tap"}, // 最短真实路径仍在本页
  ]}, network);
  const key = traceAnswerKey(draft, shape);
  assert.equal(key.cases[0].route, ROUTE.SAME_PAGE);
  // 学生改走真实的借外页绕行，却仍答“本页接通”：边都真实，但页跨度与判断矛盾。
  const detour = {route: ROUTE.SAME_PAGE, edges: [
    {from: "send/S1/out", to: "send/JX1/tap"},
    {from: "send/JX1/tap", to: "send/PX1/tap"},
    {from: "send/PX1/tap", to: "receive/PX1/tap"},
    {from: "receive/PX1/tap", to: "receive/P1/tap"},
    {from: "receive/P1/tap", to: "send/P1/tap"},
  ]};
  const result = gradeSubmission(key, {answers: [detour]}).results[0];
  assert.equal(result.ok, false);
  assert.equal(result.reason, "evidence-crosses-page");
});

test("trace store records, grades and serves teacher/student sheets over HTTP", async () => {
  const folder = await mkdtemp(join(tmpdir(), "trace-http-"));
  const server = app(join(folder, "draft.json"));
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const base = "http://127.0.0.1:" + server.address().port + "/api/trace-desk";
    const plan = {title: "HTTP 追踪", cases};
    const saved = await fetch(base + "/records", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({baseRevision: 0, archiveRevision: 0, plan}),
    });
    assert.equal(saved.status, 201);
    const record = await saved.json();
    const answers = record.answerKey.cases.map(answer => answer.connected
      ? {route: answer.route, edges: answer.hops.map(hop => ({from: hop.from, to: hop.to}))}
      : {route: "open", edges: []});
    const good = await (await fetch(base + "/records/" + record.id + "/grade", {
      method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({answers}),
    })).json();
    assert.equal(good.passed, true);
    const teacher = await (await fetch(base + "/records/" + record.id + "/teacher.html")).text();
    const student = await (await fetch(base + "/records/" + record.id + "/student.html")).text();
    assert.match(teacher, new RegExp(ROUTE_TEXT[ROUTE.CROSS_PAGE]));
    assert.match(teacher, /跨页口/);
    // 学生卷只有空白勾选，不出现任何已判定路类结论或逐跳出处。
    assert.doesNotMatch(student, /跨页口「|总线别名|导线 w/);
    assert.ok(!student.includes("无真实路径"));
    const bad = answers.slice();
    bad[3] = {route: "same-page", edges: [{from: "send/M1/b", to: "send/S1/out"}]};
    const failedResponse = await fetch(base + "/records/" + record.id + "/grade", {
      method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({answers: bad}),
    });
    const failed = await failedResponse.json();
    assert.equal(failed.passed, false);
    const csv = await (await fetch(base + "/records/" + record.id + "/grade?format=csv", {
      method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({answers: bad}),
    })).text();
    assert.match(csv, /不通过/);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(folder, {recursive: true, force: true});
  }
});

test("trace store pins to the saved revision and conflicts on a stale draft", async () => {
  const folder = await mkdtemp(join(tmpdir(), "trace-store-"));
  try {
    const filename = join(folder, "draft.json");
    const base = createStore(filename, seed);
    const traces = createTraceStore(filename, base);
    const plan = traceShape({title: "r", cases: [cases[0]]}, traceNetwork(seed));
    const record = traces.record({baseRevision: 0, archiveRevision: 0, plan});
    assert.equal(record.answerKey.cases[0].route, ROUTE.SAME_PAGE);
    base.save(edit(seed, {type: "remove-wire", page: "send", id: "w2"}), 0);
    assert.throws(() => traces.inspect({baseRevision: 0, plan}), /图稿变了/);
    // 旧题仍按保存时底稿判为接通，不被后来改线影响。
    const reopened = traces.get(record.id);
    assert.equal(reopened.answerKey.cases[0].connected, true);
  } finally {
    await rm(folder, {recursive: true, force: true});
  }
});
