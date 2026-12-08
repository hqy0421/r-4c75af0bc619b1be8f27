import {ROUTE_TEXT} from "../model/trace.js";
import {traceAnswerKey} from "../model/trace.js";

function quote(value) {
  let text = String(value ?? "");
  if (/^[+\-=@]/.test(text.trimStart())) text = "'" + text;
  return /["\r\n,]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

function xml(value) {
  return String(value).replace(/[<>&"']/g, ch => ({
    "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;",
  })[ch]);
}

const STYLE = `
:root { font: 16px/1.5 system-ui,sans-serif; background: #f0f2ee; color: #253233; }
body { max-width: 68rem; margin: auto; padding: 1rem; }
header,section { background: white; margin: .7rem 0 1rem; padding: .9rem 1.1rem; border: 1px solid #c5d3d0; }
h1,h2,p { margin: 0 0 .65rem; }
table { width: 100%; border-collapse: collapse; text-align: left; }
td,th { padding: .32rem .55rem; border-bottom: 1px solid #d9e5df; vertical-align: top; }
.hop { font-family: ui-monospace,monospace; font-size: .86rem; }
.tag-ok { color: #2a624a; font-weight: 650; }
.tag-bad { color: #992a28; font-weight: 670; }
.notes { white-space: pre-wrap; }
@media print { :root { background: white; } section { break-inside: avoid; } }
`;

function hopText(hop) {
  if (hop.kind === "wire") return "导线 " + hop.wire + "（" + hop.page + " 页）";
  if (hop.kind === "port") return "跨页口「" + hop.port + "」";
  return "总线别名 " + hop.alias + " 第 " + hop.bit + " 位";
}

function pageTitles(draft) {
  return Object.fromEntries(draft.pages.map(page => [page.id, page.title]));
}

function endpointText(key, titles) {
  const [page, node, pin] = key.split("/");
  return (titles[page] ?? page) + " · " + node + "/" + pin;
}

// 教师核对单：给出每对引脚的真实路类、经过图页和逐跳出处。
export function traceTeacherHTML(record) {
  const titles = pageTitles(record.draft);
  const key = traceAnswerKey(record.draft, record.plan);
  const rows = key.cases.map(item => {
    const hops = item.connected
      ? "<ol class='hop'>" + item.hops.map(hop =>
          "<li>" + xml(hopText(hop)) + "：" + xml(hop.from) + " → " + xml(hop.to) + "</li>").join("") + "</ol>"
      : "无真实路径（相交线无接点不计）";
    return [
      "<tr>",
      "<th scope='row'>" + item.number + "</th>",
      "<td>" + xml(endpointText(item.from, titles)) + "<br>→ " + xml(endpointText(item.to, titles)) + "</td>",
      "<td>" + xml(ROUTE_TEXT[item.route]) + "</td>",
      "<td>" + item.pages.map(page => xml(titles[page] ?? page)).join(" → ") + "</td>",
      "<td>" + hops + "</td>",
      "</tr>",
    ].join("");
  });
  return [
    "<!doctype html><html lang='zh-Hans'><meta charset='utf-8'>",
    "<meta name='viewport' content='width=device-width,initial-scale=1'>",
    "<meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; style-src 'unsafe-inline'\">",
    "<title>" + xml(record.plan.title) + "</title><style>" + STYLE + "</style><body>",
    "<header><h1>" + xml(record.plan.title) + " · 教师核对单</h1>",
    "<p>底稿 r" + record.baseRevision + " · 按真实接线路径核对</p>",
    "<p class='notes'>" + xml(record.plan.aim) + "</p></header>",
    "<section><table><thead><tr><th>小题</th><th>引脚对</th><th>真实路类</th><th>经过图页</th><th>逐段出处</th></tr></thead>",
    "<tbody>" + rows.join("") + "</tbody></table></section></body></html>",
  ].join("\n");
}

// 学生空白卷：只给引脚对与三个路类选项，不泄露任何路径信息。
export function traceStudentHTML(record) {
  const titles = pageTitles(record.draft);
  const rows = record.plan.cases.map((item, index) => [
    "<tr>",
    "<th scope='row'>" + (index + 1) + "</th>",
    "<td>" + xml(endpointText(item.from, titles)) + "<br>→ " + xml(endpointText(item.to, titles)) + "</td>",
    "<td>" + (item.prompt ? xml(item.prompt) : "—") + "</td>",
    "<td>□ 本页接通　□ 借外页接通　□ 断开</td>",
    "<td class='notes'>________________________</td>",
    "</tr>",
  ].join(""));
  return [
    "<!doctype html><html lang='zh-Hans'><meta charset='utf-8'>",
    "<meta name='viewport' content='width=device-width,initial-scale=1'>",
    "<meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; style-src 'unsafe-inline'\">",
    "<title>" + xml(record.plan.title) + "</title><style>" + STYLE + "</style><body>",
    "<header><h1>" + xml(record.plan.title) + " · 学生接线追踪卷</h1>",
    "<p>底稿 r" + record.baseRevision + " · 提示：画在一起的线若无接点不算接通，跨页要写清借哪一页。</p>",
    "<p class='notes'>" + xml(record.plan.aim) + "</p></header>",
    "<section><table><thead><tr><th>小题</th><th>引脚对</th><th>题目提示</th><th>你的判断</th><th>逐段端点证据</th></tr></thead>",
    "<tbody>" + rows.join("") + "</tbody></table></section></body></html>",
  ].join("\n");
}

// 评分结果导出：逐小题给出对错、原因和学生提交 vs 真实路径。
export function traceGradeCSV(graded, record) {
  const titles = pageTitles(record.draft);
  const key = traceAnswerKey(record.draft, record.plan);
  const header = ["练习", "底稿版本", "小题", "起点", "终点", "真实路类", "学生判断", "是否通过", "未通过原因"];
  const rows = [header];
  graded.results.forEach((result, index) => {
    const answer = key.cases[index];
    rows.push([
      record.plan.title, record.baseRevision, result.number,
      endpointText(answer.from, titles), endpointText(answer.to, titles),
      ROUTE_TEXT[result.route], ROUTE_TEXT[result.choice] ?? result.choice,
      result.ok ? "通过" : "不通过", result.detail,
    ]);
  });
  return "﻿" + rows.map(row => row.map(quote).join(",")).join("\r\n") + "\r\n";
}
