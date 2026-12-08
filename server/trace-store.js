import {existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync} from "node:fs";
import {dirname} from "node:path";
import {randomUUID} from "node:crypto";

import {gradeSubmission, traceAnswerKey, traceShape} from "../model/trace.js";
import {traceNetwork} from "../topology/trace.js";
import {describeEndpoints, lessonTopology} from "./teaching-helpers.js";

const SCHEMA = "circuitfolio-trace-classes/1";
const LIMIT = 16;
const FILENAME_LIMIT = 12 * 1024 * 1024;

function checkID(key) {
  return typeof key === "string" && /^[a-f\d]{32}$/.test(key);
}

function initially() {
  return {schema: SCHEMA, revision: 0, lessons: []};
}

function conflict(message) {
  return Object.assign(new Error(message), {status: 409});
}

function validateFile(state) {
  if (state?.schema !== SCHEMA || !Number.isSafeInteger(state.revision) || state.revision < 0 ||
      !Array.isArray(state.lessons) || state.lessons.length > LIMIT) throw new Error("接线追踪文件无效");
  const unique = new Set();
  for (const lesson of state.lessons) {
    if (!checkID(lesson?.id) || unique.has(lesson.id) || typeof lesson.recorded !== "string" ||
        !Number.isSafeInteger(lesson.baseRevision) || lesson.baseRevision < 0 || !lesson.draft?.pages?.length) {
      throw new Error("接线追踪编号或底稿无效");
    }
    unique.add(lesson.id);
  }
  return state;
}

function readFile(filename) {
  return existsSync(filename) ? validateFile(JSON.parse(readFileSync(filename, "utf8"))) : initially();
}

function snapshot(filename, state) {
  const payload = JSON.stringify(validateFile(state));
  if (Buffer.byteLength(payload) > FILENAME_LIMIT) throw new Error("接线追踪文件达到容量上限");
  mkdirSync(dirname(filename), {recursive: true});
  const target = filename + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(target, payload, {flag: "wx"});
    renameSync(target, filename);
  } finally {
    if (existsSync(target)) unlinkSync(target);
  }
}

function mainRow(row, current) {
  return {id: row.id, recorded: row.recorded, title: row.plan.title, cases: row.plan.cases.length,
          baseRevision: row.baseRevision, current: row.baseRevision === current};
}

function compiled(record) {
  const answerKey = traceAnswerKey(record.draft, record.plan);
  return {
    ...record,
    plan: record.plan,
    answerKey: {cases: answerKey.cases},
    endpoints: describeEndpoints(lessonTopology(record.draft)),
  };
}

export function createTraceStore(filename, store, now = () => new Date()) {
  const archive = filename + ".traces";
  return {
    catalog() {
      const {revision, draft} = store.load();
      const topology = lessonTopology(draft);
      const network = traceNetwork(draft);
      const pages = Object.fromEntries(draft.pages.map(page => [page.id, page.title]));
      const allEndpoints = [...network.endpoints.values()].map(endpoint => ({
        ...endpoint,
        pageTitle: pages[endpoint.page],
        signal: topology.byEndpoint.get(endpoint.key)?.label,
      })).sort((a, b) =>
        (pages[a.page] ?? a.page).localeCompare(pages[b.page] ?? b.page, "zh")
        || a.key.localeCompare(b.key, "en"));
      return {
        revision, title: draft.title,
        ...describeEndpoints(topology),
        allEndpoints,
        endpointCount: network.endpoints.size,
        edgeCount: network.edges.length,
      };
    },

    list() {
      const state = readFile(archive);
      const current = store.load().revision;
      return {revision: state.revision, current, lessons: state.lessons.map(item => mainRow(item, current))};
    },

    inspect(input) {
      const current = store.load();
      if (input?.baseRevision !== current.revision) throw conflict("图稿变了，请先重新读取端点");
      const network = traceNetwork(current.draft);
      const plan = traceShape(input.plan, network);
      const answerKey = traceAnswerKey(current.draft, plan);
      return {
        baseRevision: current.revision, plan, draft: current.draft,
        answerKey: {cases: answerKey.cases},
        endpoints: describeEndpoints(lessonTopology(current.draft)),
      };
    },

    record(input) {
      const {baseRevision, draft, plan} = this.inspect(input);
      const archiveState = readFile(archive);
      if (input?.archiveRevision !== archiveState.revision) throw conflict("题目清单变了，请先刷新");
      if (archiveState.lessons.length >= LIMIT) throw new Error("当前档案最多收录 " + LIMIT + " 份追踪题");
      const record = {id: randomUUID().replaceAll("-", ""), recorded: now().toISOString(),
                      baseRevision, draft, plan};
      archiveState.lessons.unshift(record);
      archiveState.revision += 1;
      snapshot(archive, archiveState);
      return compiled(record);
    },

    grade(id, submission) {
      const existing = this.get(id);
      const answerKey = traceAnswerKey(existing.draft, existing.plan);
      const graded = gradeSubmission(answerKey, submission);
      return {id: existing.id, title: existing.plan.title, baseRevision: existing.baseRevision, ...graded};
    },

    get(id) {
      const state = readFile(archive);
      const original = checkID(id) && state.lessons.find(row => row.id === id);
      if (!original) throw Object.assign(new Error("找不到这份接线追踪题"), {status: 404});
      return compiled(original);
    },
  };
}
