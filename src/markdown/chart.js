// The numbers behind a chart as a table.
import { inline, plainCell, table } from "./write.js";

const kinds = { bar: "Sütun grafik", line: "Çizgi grafik", pie: "Pasta grafik", area: "Alan grafik", scatter: "Dağılım grafiği", radar: "Radar grafik", bubble: "Kabarcık grafik", stock: "Borsa grafiği" };
const number = value => (Number.isFinite(value) ? value.toLocaleString("tr", { maximumFractionDigits: 15 }) : "");

export function chartBlocks(chart) {
  if (!chart) return ["[Grafik: verisi okunamadı]"];
  const { series = [], categories = [], title } = chart;
  const blocks = [`**${kinds[chart.type] ?? "Grafik"}${title ? `: ${inline([{ text: title }])}` : ""}**`];
  const length = Math.max(categories.length, ...series.map(({ values }) => values.length), 0);
  if (!length || !series.length) return blocks;
  const own = series.some(({ xValues }) => xValues?.length);
  const missing = ({ blanks = [], notAvailable = [] }, index) => blanks.includes(index) || notAvailable.includes(index);
  const names = series.map(({ name }, index) => name || `Seri ${index + 1}`);
  const head = own ? series.flatMap((_, index) => [`${names[index]} (x)`, names[index]]) : ["", ...names];
  const rows = Array.from({ length }, (_, index) => {
    const value = one => (missing(one, index) ? "" : number(one.values[index]));
    return own ? series.flatMap(one => [one.xValues?.length ? number(one.xValues[index]) : categories[index] ?? "", value(one)]) : [categories[index] ?? String(index + 1), ...series.map(value)];
  });
  return [...blocks, ...table([head, ...rows].map(row => row.map(plainCell)))];
}
