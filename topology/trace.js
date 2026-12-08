import {indexDraft, keyOf, nodeKey} from "../model/draft.js";

// 边的类型只来自真实的连接声明，纸上相交但没有共用端点的两条线不会产生任何边。
export const EDGE = {
  WIRE: "wire",      // 同一图页上的一根导线
  PORT: "port",      // 同名跨页端口把两页的端点接到一起
  ALIAS: "alias",    // 等宽总线别名按同序位接通
};

function addEdge(adjacency, left, right, edge) {
  const forward = {...edge, from: left, to: right};
  const backward = {...edge, from: right, to: left};
  adjacency.get(left).push(forward);
  adjacency.get(right).push(backward);
}

// 建立“端点为节点、真实连接声明为边”的无向图，并保留每条边的出处，
// 让任何一段证据都能回到具体导线 / 跨页口 / 总线别名。
export function traceNetwork(draft) {
  const {endpoints, nodes} = indexDraft(draft);
  const adjacency = new Map([...endpoints.keys()].map(key => [key, []]));
  const edges = [];
  const remember = (left, right, edge) => {
    edges.push({...edge, from: left, to: right});
    addEdge(adjacency, left, right, edge);
  };

  for (const page of draft.pages) {
    for (const wire of page.wires) {
      const a = keyOf(page.id, wire.a.node, wire.a.pin);
      const b = keyOf(page.id, wire.b.node, wire.b.pin);
      remember(a, b, {kind: EDGE.WIRE, page: page.id, wire: wire.id});
    }
  }

  const portGroups = new Map();
  for (const endpoint of endpoints.values()) {
    if (endpoint.kind !== "port") continue;
    const group = portGroups.get(endpoint.label) ?? [];
    group.push(endpoint.key);
    portGroups.set(endpoint.label, group);
  }
  for (const [label, group] of portGroups) {
    for (let index = 1; index < group.length; index += 1) {
      remember(group[0], group[index], {kind: EDGE.PORT, port: label});
    }
  }

  const skippedAliases = [];
  for (const alias of draft.aliases) {
    const leftNode = nodes.get(nodeKey(alias.left.page, alias.left.node));
    const rightNode = nodes.get(nodeKey(alias.right.page, alias.right.node));
    if (leftNode.width !== rightNode.width) {
      skippedAliases.push(alias.id);
      continue;
    }
    for (let bit = 0; bit < leftNode.width; bit += 1) {
      const a = keyOf(alias.left.page, alias.left.node, bit);
      const b = keyOf(alias.right.page, alias.right.node, bit);
      remember(a, b, {kind: EDGE.ALIAS, alias: alias.id, bit});
    }
  }

  return {draft, endpoints, nodes, adjacency, edges, skippedAliases};
}

function endpointPage(network, key) {
  return network.endpoints.get(key)?.page;
}

// 在无向图上求一条最短实际路径，返回逐跳（hop）序列；找不到时返回 null。
export function findPath(network, startKey, endKey) {
  if (!network.adjacency.has(startKey) || !network.adjacency.has(endKey)) return null;
  if (startKey === endKey) return {start: startKey, end: endKey, hops: [], pages: [endpointPage(network, startKey)]};
  const previous = new Map([[startKey, null]]);
  const queue = [startKey];
  let head = 0;
  while (head < queue.length) {
    const current = queue[head++];
    if (current === endKey) break;
    for (const edge of network.adjacency.get(current)) {
      if (previous.has(edge.to)) continue;
      previous.set(edge.to, {from: current, edge});
      queue.push(edge.to);
    }
  }
  if (!previous.has(endKey)) return null;
  const hops = [];
  let cursor = endKey;
  while (cursor !== startKey) {
    const step = previous.get(cursor);
    hops.unshift(step.edge);
    cursor = step.from;
  }
  const pages = [];
  for (const key of [startKey, ...hops.map(hop => hop.to)]) {
    const page = endpointPage(network, key);
    if (pages[pages.length - 1] !== page) pages.push(page);
  }
  return {start: startKey, end: endKey, hops, pages};
}

export const ROUTE = {
  SAME_PAGE: "same-page", // 全程在同一图页内接通
  CROSS_PAGE: "cross-page", // 必须借跨页口或总线别名到另一页才接通
  OPEN: "open",            // 没有任何实际路径，相交的线不能拿来凑
};

// 依据真实路径把一对端点归入三类，并把逐跳出处一并返回供出题与核对。
export function traceBetween(draft, startKey, endKey) {
  const network = traceNetwork(draft);
  return traceNetworkBetween(network, startKey, endKey);
}

export function traceNetworkBetween(network, startKey, endKey) {
  const path = findPath(network, startKey, endKey);
  if (!path) {
    return {start: startKey, end: endKey, connected: false, route: ROUTE.OPEN, hops: [], pages: []};
  }
  const route = path.pages.length > 1 ? ROUTE.CROSS_PAGE : ROUTE.SAME_PAGE;
  return {
    start: startKey, end: endKey, connected: true, route,
    hops: path.hops, pages: path.pages,
  };
}

// 列出某端点实际相连的每一条边，供学生在图上逐段核对。
export function edgesAt(network, key) {
  return network.adjacency.get(key) ?? [];
}
