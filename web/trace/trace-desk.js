import {drawTraceBoard} from "./trace-board.js";
import {control, element, id, pointLabel, request, send, setOptions, table, ROUTE_TEXT, EDGE_TEXT} from "./trace-view.js";

const ROUTES = ["same-page", "cross-page", "open"];
const panes = [...document.querySelectorAll("[data-pane]")];
const tabs = [...id("tabs").querySelectorAll("[data-view]")];

function screen(view) {
  for (const pane of panes) pane.hidden = pane.id !== view;
  for (const button of tabs) {
    if (button.dataset.view === view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
}

function notify(message, failed = false) {
  const output = id("status");
  output.textContent = message;
  output.classList.toggle("error", failed);
}

// 学生正在编排的一条逐段证据。
function blankEvidence() {
  return {route: "", edges: []};
}

class TraceDesk {
  constructor() {
    this.catalog = null;
    this.cases = [];
    this.preview = null;
    this.currentRecord = null;
    this.graded = null;
    this.evidence = [];
    this.boardPage = "";
    id("refresh-catalog").addEventListener("click", () => this.loadCatalog());
    id("add-case").addEventListener("click", () => this.addCase());
    id("try-trace").addEventListener("click", () => this.runPreview());
    id("save-trace").addEventListener("click", () => this.saveRecord());
    id("refresh-records").addEventListener("click", () => this.loadArchive());
    id("grade-submit").addEventListener("click", () => this.submitGrade());
    id("grade-case").addEventListener("change", () => this.showCase());
    id("board-page").addEventListener("change", () => this.drawBoard());
  }

  async loadCatalog() {
    try {
      this.catalog = await request("/catalog");
      id("draft-name").textContent = this.catalog.title + " · 已保存 r" + this.catalog.revision
        + " · " + this.catalog.endpointCount + " 个端点、" + this.catalog.edgeCount + " 条真实连接";
      if (!this.cases.length) this.cases.push({from: "", to: "", prompt: ""});
      this.renderCases();
      notify("已按已保存图稿读取真实端点与连接。");
    } catch (error) {
      notify(error.message, true);
    }
  }

  addCase() {
    if (this.cases.length >= 24) {
      notify("一份追踪题最多 24 个小题。", true);
      return;
    }
    this.cases.push({from: "", to: "", prompt: ""});
    this.renderCases();
  }

  renderCases() {
    const zone = id("case-list");
    zone.replaceChildren(...this.cases.map((_, index) => this.caseCard(index)));
  }

  endpointChoices() {
    // 任意角色的真实端点都可作为引脚对，覆盖 marker / junction / bus / port 等。
    return this.catalog.allEndpoints.map(end => [end.key, pointLabel(end)]);
  }

  caseCard(index) {
    const item = this.cases[index];
    const article = element("article", undefined, "case-card");
    article.dataset.case = String(index + 1);
    const head = element("h4", "第 " + (index + 1) + " 小题");
    const choices = this.endpointChoices();
    const from = element("select");
    const to = element("select");
    setOptions(from, [["", "选择起点引脚"], ...choices], item.from);
    setOptions(to, [["", "选择终点引脚"], ...choices], item.to);
    from.addEventListener("change", () => { item.from = from.value; });
    to.addEventListener("change", () => { item.to = to.value; });
    const prompt = element("input");
    prompt.placeholder = "题目提示（可选）";
    prompt.maxLength = 200;
    prompt.value = item.prompt;
    prompt.addEventListener("input", () => { item.prompt = prompt.value; });
    const remove = control("移除", () => {
      this.cases.splice(index, 1);
      this.renderCases();
    });
    remove.disabled = this.cases.length <= 1;
    const fields = element("div", undefined, "case-fields");
    fields.append(labelWrap("起点", from), labelWrap("终点", to), labelWrap("提示", prompt), remove);
    article.append(head, fields);
    return article;
  }

  serialize() {
    return {
      baseRevision: this.catalog.revision,
      plan: {
        title: id("trace-title").value,
        aim: id("trace-aim").value,
        cases: this.cases.map(item => ({from: item.from, to: item.to, prompt: item.prompt})),
      },
    };
  }

  async runPreview() {
    try {
      this.preview = await send("/preview", this.serialize());
      this.showAnswerKey(this.preview);
      notify("已按真实接线路径生成标准答案，本页路 / 借外页路 / 断开已区分。");
    } catch (error) {
      notify(error.message, true);
    }
  }

  showAnswerKey(data) {
    id("key-empty").hidden = true;
    id("key-content").hidden = false;
    const rows = data.answerKey.cases.map(item => [
      item.number,
      item.from + " → " + item.to,
      ROUTE_TEXT[item.route],
      item.connected ? item.pages.map(p => data.endpoints.pages[p] ?? p).join(" → ") : "—",
      item.connected ? item.hops.length : 0,
    ]);
    id("answer-key").replaceChildren(table(
      "标准答案（按真实接线）", ["小题", "引脚对", "真实路类", "经过图页", "段数"], rows, "没有小题。"));
  }

  async saveRecord() {
    try {
      const archive = await request("");
      this.currentRecord = await send("/records", {...this.serialize(), archiveRevision: archive.revision});
      this.showAnswerKey(this.currentRecord);
      this.wireRecordLinks(this.currentRecord);
      await this.loadArchive();
      notify("追踪题及所用底稿已保存，后续改图不影响这份题。");
    } catch (error) {
      notify(error.message, true);
    }
  }

  wireRecordLinks(record) {
    const path = "/api/trace-desk/records/" + encodeURIComponent(record.id);
    id("teacher-sheet").href = path + "/teacher.html";
    id("student-sheet").href = path + "/student.html";
    id("record-title").textContent = record.plan.title;
    id("record-handoff").hidden = false;
  }

  async loadArchive() {
    try {
      const data = await request("");
      const rows = data.lessons.map(row => [
        control(row.title, () => this.openRecord(row.id)),
        "r" + row.baseRevision, row.cases,
        row.current ? "当前图稿" : "历史图稿",
        new Date(row.recorded).toLocaleString("zh-Hans", {dateStyle: "short", timeStyle: "short"}),
      ]);
      id("archive-list").replaceChildren(table(
        "追踪题档案", ["题名", "底稿", "小题", "状态", "保存"], rows, "档案为空。"));
    } catch (error) {
      notify(error.message, true);
    }
  }

  async openRecord(key) {
    try {
      this.currentRecord = await request("/records/" + encodeURIComponent(key));
      this.wireRecordLinks(this.currentRecord);
      this.beginWorksheet(this.currentRecord);
      screen("worksheet");
      notify("已打开题目，可逐小题作答。");
    } catch (error) {
      notify(error.message, true);
    }
  }

  beginWorksheet(record) {
    this.evidence = record.answerKey.cases.map(() => blankEvidence());
    id("worksheet-empty").hidden = true;
    id("worksheet-body").hidden = false;
    id("worksheet-title").textContent = record.plan.title;
    setOptions(id("grade-case"), record.answerKey.cases.map(item => [
      String(item.number), "第 " + item.number + " 题 · " + item.from + " → " + item.to,
    ]), "1");
    setOptions(id("board-page"), record.draft.pages.map(page => [page.id, page.title]));
    this.graded = null;
    id("grade-result").replaceChildren();
    this.showCase();
  }

  activeIndex() {
    return Math.max(0, Number(id("grade-case").value) - 1);
  }

  showCase() {
    const record = this.currentRecord;
    if (!record) return;
    const index = this.activeIndex();
    const answer = record.answerKey.cases[index];
    const data = this.evidence[index];
    id("case-prompt").textContent = answer.prompt || "判断下面这对引脚的真实接线路径。";
    id("case-endpoints").textContent = answer.from + "  →  " + answer.to;

    const routeZone = id("route-choice");
    routeZone.replaceChildren();
    for (const route of ROUTES) {
      const radio = element("input");
      radio.type = "radio";
      radio.name = "route";
      radio.value = route;
      radio.checked = data.route === route;
      radio.addEventListener("change", () => { data.route = route; this.renderEvidence(); });
      const label = element("label", ROUTE_TEXT[route], "check");
      label.prepend(radio);
      routeZone.append(label);
    }
    this.boardPage = record.draft.pages.some(p => p.id === answer.from.split("/")[0])
      ? answer.from.split("/")[0] : record.draft.pages[0].id;
    id("board-page").value = this.boardPage;
    this.renderEvidence();
    this.drawBoard();
  }

  renderEvidence() {
    const index = this.activeIndex();
    const data = this.evidence[index];
    const zone = id("evidence-list");
    const connected = data.route && data.route !== "open";
    id("evidence-help").textContent = connected
      ? "按电流方向逐段添加：每段选择两个真实端点，它们之间必须有导线 / 跨页口 / 总线别名。"
      : "判断为断开时不需要接线证据；相交而无接点的线不能算接通。";
    const rows = data.edges.map((edge, edgeIndex) => {
      const choices = this.edgeEndpointChoices();
      const from = element("select");
      const to = element("select");
      setOptions(from, [["", "段起点"], ...choices], edge.from);
      setOptions(to, [["", "段终点"], ...choices], edge.to);
      from.addEventListener("change", () => { edge.from = from.value; this.drawBoard(); });
      to.addEventListener("change", () => { edge.to = to.value; this.drawBoard(); });
      const drop = control("删除段", () => {
        data.edges.splice(edgeIndex, 1);
        this.renderEvidence();
      });
      return [edgeIndex + 1, from, "→", to, drop];
    });
    zone.replaceChildren(table(
      "逐段端点证据", ["段", "从端点", "", "到端点", ""], rows, "还没有添加证据段。"));
    const add = id("add-edge");
    add.hidden = !connected;
    add.onclick = () => {
      data.edges.push({from: "", to: ""});
      this.renderEvidence();
    };
  }

  edgeEndpointChoices() {
    // 直接复用服务端按真实端子定义给出的全端点，避免前端重复推导引脚。
    return this.catalog.allEndpoints.map(end => [end.key, pointLabel(end)]);
  }

  drawBoard() {
    const record = this.currentRecord;
    if (!record) return;
    const pageId = id("board-page").value || record.draft.pages[0].id;
    const page = record.draft.pages.find(p => p.id === pageId);
    const index = this.activeIndex();
    const data = this.evidence[index];
    const activeEndpoints = new Set();
    const activeWires = new Set();
    for (const edge of data.edges) {
      if (edge.from) activeEndpoints.add(edge.from);
      if (edge.to) activeEndpoints.add(edge.to);
      const wire = page.wires.find(w =>
        (pageId + "/" + w.a.node + "/" + w.a.pin === edge.from && pageId + "/" + w.b.node + "/" + w.b.pin === edge.to) ||
        (pageId + "/" + w.b.node + "/" + w.b.pin === edge.from && pageId + "/" + w.a.node + "/" + w.a.pin === edge.to));
      if (wire) activeWires.add(wire.id);
    }
    drawTraceBoard(id("trace-board"), page, {
      activeEndpoints, activeWires,
      onTerminal: key => this.pickTerminal(key),
    });
  }

  pickTerminal(key) {
    const index = this.activeIndex();
    const data = this.evidence[index];
    if (data.route === "open" || !data.route) return;
    // 点图板端点：依次填进当前最后一段的空槽，或新开一段。
    let last = data.edges[data.edges.length - 1];
    if (!last || (last.from && last.to)) {
      last = {from: key, to: ""};
      data.edges.push(last);
    } else if (!last.from) {
      last.from = key;
    } else {
      last.to = key;
    }
    this.renderEvidence();
    this.drawBoard();
  }

  async submitGrade() {
    const record = this.currentRecord;
    try {
      const answers = this.evidence.map(data => ({
        route: data.route || undefined,
        edges: data.route === "open" ? [] : data.edges.filter(e => e.from && e.to),
      }));
      this.graded = await send("/records/" + encodeURIComponent(record.id) + "/grade", {answers});
      this.renderGrade();
    } catch (error) {
      notify(error.message, true);
    }
  }

  renderGrade() {
    const grade = this.graded;
    id("grade-score").textContent = "得分 " + grade.score + " / " + grade.total
      + (grade.passed ? " · 全部通过" : " · 有未通过小题");
    const record = this.currentRecord;
    const rows = grade.results.map((result, index) => {
      const answer = record.answerKey.cases[index];
      const detail = control(result.ok ? "通过" : "不通过", () => {
        id("grade-case").value = String(result.number);
        this.showCase();
        this.explainResult(result, answer);
      });
      return [
        result.number,
        result.from + " → " + result.to,
        ROUTE_TEXT[result.route],
        result.choice ? ROUTE_TEXT[result.choice] : "未作答",
        detail,
        result.detail,
      ];
    });
    id("grade-result").replaceChildren(table(
      "逐题核对", ["小题", "引脚对", "真实路类", "你的判断", "结论", "说明"], rows, "没有结果。"));
    const link = id("grade-csv");
    link.hidden = false;
    link.removeAttribute("href");
    link.onclick = () => this.downloadGradeCsv(record);
  }

  async downloadGradeCsv(record) {
    try {
      const answers = this.evidence.map(data => ({
        route: data.route || undefined,
        edges: data.route === "open" ? [] : data.edges.filter(e => e.from && e.to),
      }));
      const response = await fetch("/api/trace-desk/records/" + encodeURIComponent(record.id)
        + "/grade?format=csv", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({answers}),
      });
      if (!response.ok) throw new Error((await response.json()).error ?? "导出失败");
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "trace-grade-r" + record.baseRevision + ".csv";
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      notify(error.message, true);
    }
  }

  explainResult(result, answer) {
    const zone = id("evidence-feedback");
    const titles = this.currentRecord.endpoints.pages;
    const nodes = [
      element("h4", result.ok ? "本小题通过" : "本小题未通过"),
      element("p", result.detail),
      element("p", "真实路类：" + ROUTE_TEXT[answer.route]
        + (answer.pages.length ? "；经过图页：" + answer.pages.map(p => titles[p] ?? p).join(" → ") : "")),
    ];
    if (answer.connected) {
      const list = element("ul");
      list.append(...answer.hops.map(hop => element("li",
        EDGE_TEXT[hop.kind](hop) + "：" + hop.from + " → " + hop.to)));
      nodes.push(list);
    } else {
      nodes.push(element("p", "两引脚之间没有真实路径。"));
    }
    zone.replaceChildren(...nodes);
  }
}

function labelWrap(title, field) {
  const label = element("label");
  label.append(document.createTextNode(title), field);
  return label;
}

const desk = new TraceDesk();
for (const tab of tabs) tab.addEventListener("click", () => screen(tab.dataset.view));
screen("plan");
desk.loadCatalog();
desk.loadArchive();
