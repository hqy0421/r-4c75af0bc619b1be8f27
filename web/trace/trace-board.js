import {pointOf} from "../../model/draft.js";
import {terminals} from "../../model/symbols.js";

const SVG = "http://www.w3.org/2000/svg";

function svg(name, attributes = {}, content) {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (content !== undefined) node.textContent = content;
  return node;
}

function makeButton(node, label, callback) {
  node.setAttribute("tabindex", "0");
  node.setAttribute("role", "button");
  node.setAttribute("aria-label", label);
  node.addEventListener("click", callback);
  node.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      callback();
    }
  });
}

function background() {
  const defs = svg("defs");
  const grid = svg("pattern", {id: "trace-grid", width: 20, height: 20, patternUnits: "userSpaceOnUse"});
  grid.append(svg("circle", {cx: 1, cy: 1, r: 1, fill: "#d1dbcd"}));
  defs.append(grid);
  return [defs, svg("rect", {width: "100%", height: "100%", fill: "url(#trace-grid)"})];
}

function shape(node) {
  if (node.kind === "symbol") {
    return svg("rect", {class: "shape", x: -40, y: -17, width: 80, height: 34, rx: 6});
  }
  if (node.kind === "bus") {
    const height = node.width * 14 + 8;
    return svg("rect", {class: "shape", x: -16, y: -height / 2, width: 32, height, rx: 4});
  }
  if (node.kind === "port") {
    return svg("path", {class: "shape", d: "M -22 0 L 0 -14 L 22 0 L 0 14 Z"});
  }
  if (node.kind === "tag") {
    return svg("path", {class: "shape", d: "M -18 -13 H 18 V 7 H 5 L 0 13 L -5 7 H -18 Z"});
  }
  return svg("circle", {class: "shape", cx: 0, cy: 0, r: 9});
}

// 在图板上画出一页，并按真实边集合高亮导线、按端点集合高亮引脚。
// 相交但没有共用端点的线只是普通线条，不会进入高亮集合。
export function drawTraceBoard(surface, page, options) {
  const {activeEndpoints = new Set(), activeWires = new Set(), onTerminal = () => {}} = options;
  const nodes = new Map(page.nodes.map(node => [node.id, node]));
  const layer = background();

  for (const wire of page.wires) {
    const a = pointOf(nodes.get(wire.a.node), wire.a.pin);
    const b = pointOf(nodes.get(wire.b.node), wire.b.pin);
    const lit = activeWires.has(wire.id);
    layer.push(svg("line", {
      class: lit ? "wire wire-on" : "wire",
      x1: a.x, y1: a.y, x2: b.x, y2: b.y,
      "data-wire": wire.id,
    }));
  }

  for (const node of page.nodes) {
    const group = svg("g", {transform: "translate(" + node.x + " " + node.y + ")"});
    group.setAttribute("class", "symbol");
    group.append(shape(node));
    group.append(svg("text", {
      x: 0, y: node.kind === "bus" ? -(node.width * 14 + 8) / 2 - 7 : -24,
      "text-anchor": "middle", "font-size": 13,
    }, node.label));
    for (const pin of terminals(node)) {
      const key = page.id + "/" + node.id + "/" + pin.id;
      const lit = activeEndpoints.has(key);
      const dot = svg("circle", {
        class: lit ? "socket socket-on" : "socket",
        cx: pin.dx, cy: pin.dy, r: 5.6, "data-key": key,
      });
      dot.append(svg("title", {}, node.label + " · " + pin.id + " · " + key));
      makeButton(dot, "端点 " + node.label + " " + pin.id, () => onTerminal(key));
      group.append(dot);
      if (node.kind === "bus") {
        group.append(svg("text", {x: 5, y: pin.dy + 3, "font-size": 9}, pin.id));
      }
    }
    layer.push(group);
  }
  surface.replaceChildren(...layer);
}
