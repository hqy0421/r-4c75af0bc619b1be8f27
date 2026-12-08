import {traceGradeCSV, traceStudentHTML, traceTeacherHTML} from "../exchange/trace-cards.js";

const BASE = "/api/trace-desk";

export function isTraceDesk(path) {
  return path === BASE || path.startsWith(BASE + "/");
}

function sendHTML(response, data, filename) {
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
    "content-disposition": 'attachment; filename="' + filename + '"',
  });
  response.end(data);
}

export async function traceRoute(traceStore, request, response, url, body, json) {
  const parts = url.pathname.slice(BASE.length).split("/").filter(Boolean);
  const method = request.method;
  if (method === "GET" && !parts.length) {
    json(response, 200, traceStore.list());
  } else if (method === "GET" && parts.length === 1 && parts[0] === "catalog") {
    json(response, 200, traceStore.catalog());
  } else if (method === "POST" && parts.length === 1 && parts[0] === "preview") {
    json(response, 200, traceStore.inspect(await body(request)));
  } else if (method === "POST" && parts.length === 1 && parts[0] === "records") {
    json(response, 201, traceStore.record(await body(request)));
  } else if (method === "POST" && parts.length === 3 && parts[0] === "records" && parts[2] === "grade") {
    const record = traceStore.get(parts[1]);
    const graded = traceStore.grade(parts[1], await body(request));
    const kind = url.searchParams.get("format");
    if (kind === "csv") {
      response.writeHead(200, {
        "content-type": "text/csv; charset=utf-8", "cache-control": "no-store",
        "content-disposition": 'attachment; filename="trace-grade-r' + record.baseRevision + '.csv"',
      });
      response.end(traceGradeCSV(graded, record));
      return;
    }
    json(response, 200, graded);
  } else if (method === "GET" && parts.length >= 2 && parts[0] === "records") {
    const record = traceStore.get(parts[1]);
    if (parts.length === 2) {
      json(response, 200, record);
    } else if (parts[2] === "teacher.html") {
      sendHTML(response, traceTeacherHTML(record), "trace-teacher-r" + record.baseRevision + ".html");
    } else if (parts[2] === "student.html") {
      sendHTML(response, traceStudentHTML(record), "trace-student-r" + record.baseRevision + ".html");
    } else {
      json(response, 404, {error: "入口不存在"});
    }
  } else {
    json(response, 404, {error: "入口不存在"});
  }
}
