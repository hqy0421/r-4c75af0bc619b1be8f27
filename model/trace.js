import {ROUTE, traceNetwork, traceNetworkBetween} from "../topology/trace.js";

export const ROUTE_CHOICES = [ROUTE.SAME_PAGE, ROUTE.CROSS_PAGE, ROUTE.OPEN];
export const ROUTE_TEXT = {
  [ROUTE.SAME_PAGE]: "本页接通",
  [ROUTE.CROSS_PAGE]: "借外页接通",
  [ROUTE.OPEN]: "断开",
};
export const MAX_TRACE_CASES = 24;

function caption(value, heading, limit, optional = false) {
  if (typeof value !== "string") {
    if (optional) return "";
    throw new Error(heading + "需要填写文字");
  }
  const label = value.trim();
  if ((!optional && !label) || [...label].length > limit) throw new Error(heading + "最长 " + limit + " 字");
  if ([...label].some(ch => ch.charCodeAt(0) < 32 && ch !== "\n" && ch !== "\t")) {
    throw new Error(heading + "有不可用字符");
  }
  return label;
}

function endpointKey(value) {
  return typeof value === "string" && /^[^/]+\/[^/]+\/[^/]+$/.test(value);
}

// 出题方选定的一对引脚：身份必须是图稿里真实存在的端点，且不能自指、不能重复。
export function traceShape(value, network) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("请选择接线追踪内容");
  const title = caption(value.title, "练习名称", 58);
  const aim = caption(value.aim ?? "", "练习说明", 380, true);
  if (!Array.isArray(value.cases) || value.cases.length < 1 || value.cases.length > MAX_TRACE_CASES) {
    throw new Error("追踪题需要 1 到 " + MAX_TRACE_CASES + " 小题");
  }
  const known = network.endpoints;
  const seen = new Set();
  const cases = value.cases.map((record, index) => {
    const heading = "第 " + (index + 1) + " 小题";
    if (!record || typeof record !== "object") throw new Error(heading + "未填写");
    if (!endpointKey(record.from) || !known.has(record.from)) throw new Error(heading + "的起点不是真实端点");
    if (!endpointKey(record.to) || !known.has(record.to)) throw new Error(heading + "的终点不是真实端点");
    if (record.from === record.to) throw new Error(heading + "的两个引脚不能相同");
    const pair = [record.from, record.to].sort().join("|");
    if (seen.has(pair)) throw new Error(heading + "与前面的引脚对重复");
    seen.add(pair);
    const prompt = caption(record.prompt ?? "", heading + "提示", 200, true);
    return {from: record.from, to: record.to, prompt};
  });
  return {title, aim, cases};
}

// 用真实接线路径给每一对引脚定标准答案。
export function traceAnswerKey(draft, shape) {
  const network = traceNetwork(draft);
  const cases = shape.cases.map((record, index) => {
    const result = traceNetworkBetween(network, record.from, record.to);
    return {
      number: index + 1,
      from: record.from,
      to: record.to,
      prompt: record.prompt,
      connected: result.connected,
      route: result.route,
      pages: result.pages,
      hops: result.hops,
    };
  });
  return {network, cases};
}

function edgeMap(network) {
  const map = new Map();
  for (const endpoint of network.adjacency.keys()) {
    for (const edge of network.adjacency.get(endpoint)) {
      // 无向边按两端排序后去重，便于按学生给出的顺序精确核对。
      const pair = [edge.from, edge.to].sort().join("|");
      if (!map.has(pair)) map.set(pair, edge);
    }
  }
  return map;
}

function gradeOpen(answer, choice, edges, network) {
  if (choice !== ROUTE.OPEN) {
    return {ok: false, reason: "actual-open", detail: "这对引脚实际断开，纸上相交的线没有接点，不能算接通"};
  }
  if (edges.length) {
    return {ok: false, reason: "open-with-edges", detail: "断开的题不能提交接线证据"};
  }
  return {ok: true, reason: "open-confirmed", detail: "确认两引脚之间没有任何真实连接"};
}

// 逐段核对学生证据：每一跳都必须是图上真实存在的边，且要首尾相接从起点走到终点。
function gradeConnected(answer, choice, edges, network) {
  if (choice === ROUTE.OPEN) {
    return {ok: false, reason: "actual-connected", detail: "这对引脚实际接通，不能答断开"};
  }
  if (choice !== answer.route) {
    return {ok: false, reason: "route-mismatch",
      detail: "接线路径要经过" + answer.pages.length + " 个图页，路类判断不正确"};
  }
  if (!edges.length) {
    return {ok: false, reason: "missing-evidence", detail: "接通的题必须逐段给出接线路径"};
  }
  const available = edgeMap(network);
  const used = new Set();
  let cursor = answer.from;
  const checked = [];
  for (let index = 0; index < edges.length; index += 1) {
    const edge = edges[index];
    if (!edge || typeof edge !== "object") {
      return {ok: false, reason: "bad-segment", detail: "第 " + (index + 1) + " 段证据格式无效"};
    }
    if (!endpointKey(edge.from) || !network.endpoints.has(edge.from)
      || !endpointKey(edge.to) || !network.endpoints.has(edge.to)) {
      return {ok: false, reason: "unknown-endpoint",
        detail: "第 " + (index + 1) + " 段引用了图上不存在的端点"};
    }
    if (edge.from !== cursor) {
      return {ok: false, reason: "broken-chain",
        detail: "第 " + (index + 1) + " 段没有从上一段的真实端点接出来"};
    }
    const pair = [edge.from, edge.to].sort().join("|");
    const real = available.get(pair);
    if (!real) {
      return {ok: false, reason: "no-contact",
        detail: "第 " + (index + 1) + " 段的两个端点之间没有真实连接（相交不等于接通）"};
    }
    if (used.has(pair)) {
      return {ok: false, reason: "reused-segment", detail: "第 " + (index + 1) + " 段重复走了同一条连接"};
    }
    used.add(pair);
    checked.push(real);
    cursor = edge.to;
  }
  if (cursor !== answer.to) {
    return {ok: false, reason: "wrong-end", detail: "证据没有走到题目指定的终点引脚"};
  }
  // 证据实际经过的图页必须与所选路类自洽：本页路不得借外页，借外页路必须真的跨页。
  const evidencePages = [];
  for (const key of [answer.from, ...checked.map(hop => hop.to)]) {
    const page = network.endpoints.get(key)?.page;
    if (evidencePages[evidencePages.length - 1] !== page) evidencePages.push(page);
  }
  if (choice === ROUTE.SAME_PAGE && evidencePages.length > 1) {
    return {ok: false, reason: "evidence-crosses-page",
      detail: "你判断为本页接通，但提交的证据借了外页：" + evidencePages.join(" → ")};
  }
  if (choice === ROUTE.CROSS_PAGE && evidencePages.length < 2) {
    return {ok: false, reason: "evidence-stays-on-page",
      detail: "你判断为借外页接通，但提交的证据始终停留在同一图页"};
  }
  return {
    ok: true,
    reason: edges.length === answer.hops.length ? "exact-path" : "valid-path",
    detail: "逐段证据与真实接线一致",
    traversed: checked,
  };
}

// 评一份学生答卷。答卷只带端点身份和边，不含任何标签，因此“另一条同名线”无法蒙混。
export function gradeSubmission(answerKey, submission) {
  if (!submission || typeof submission !== "object") throw new Error("请提交接线追踪答卷");
  if (!Array.isArray(submission.answers)) throw new Error("答卷需要包含各小题答案");
  if (submission.answers.length !== answerKey.cases.length) {
    throw new Error("答卷小题数与题目不一致");
  }
  const results = answerKey.cases.map((answer, index) => {
    const record = submission.answers[index];
    const choice = record?.route;
    if (!ROUTE_CHOICES.includes(choice)) {
      return {number: index + 1, from: answer.from, to: answer.to, ok: false,
        route: answer.route, reason: "no-answer", detail: "没有给出路类判断"};
    }
    const edges = Array.isArray(record?.edges) ? record.edges : [];
    const verdict = answer.connected
      ? gradeConnected(answer, choice, edges, answerKey.network)
      : gradeOpen(answer, choice, edges, answerKey.network);
    return {
      number: index + 1, from: answer.from, to: answer.to,
      connected: answer.connected, route: answer.route,
      choice, ok: verdict.ok, reason: verdict.reason, detail: verdict.detail,
      expectedHops: answer.hops, pages: answer.pages,
      traversed: verdict.traversed ?? [],
    };
  });
  const score = results.filter(row => row.ok).length;
  return {
    title: submission.title ?? answerKey.title,
    total: results.length,
    score,
    passed: score === results.length,
    results,
  };
}
