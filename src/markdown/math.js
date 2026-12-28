// Formulas of Word and PowerPoint as LaTeX, the form in which language models know formulas.

const commands = { "∑": "\\sum", "∏": "\\prod", "∐": "\\coprod", "∫": "\\int", "∬": "\\iint", "∭": "\\iiint", "∮": "\\oint", "⋃": "\\bigcup", "⋂": "\\bigcap",
  "∞": "\\infty", "±": "\\pm", "×": "\\times", "÷": "\\div", "⋅": "\\cdot", "≤": "\\le", "≥": "\\ge", "≠": "\\ne", "≈": "\\approx", "→": "\\to", "∈": "\\in", "∂": "\\partial", "√": "\\sqrt{}",
  "α": "\\alpha", "β": "\\beta", "γ": "\\gamma", "δ": "\\delta", "ε": "\\varepsilon", "θ": "\\theta", "λ": "\\lambda", "μ": "\\mu", "π": "\\pi", "ρ": "\\rho", "σ": "\\sigma", "φ": "\\varphi", "ω": "\\omega", "Δ": "\\Delta", "Σ": "\\Sigma", "Ω": "\\Omega" };
const accents = { "\u0302": "hat", "\u0303": "tilde", "\u0304": "bar", "\u0305": "overline", "\u0307": "dot", "\u0308": "ddot", "\u20d7": "vec", "\u030c": "check" };
const functions = /^(sin|cos|tan|cot|sec|csc|log|ln|exp|lim|max|min|sup|inf|det|gcd|arg|dim|ker|sinh|cosh|tanh|arcsin|arccos|arctan)$/;

function letters(text) {
  let result = "";
  for (const character of text) {
    if (commands[character]) result += `${commands[character]} `;
    else result += /[#$%&_{}]/.test(character) ? `\\${character}` : character === "\\" ? "\\backslash " : character;
  }
  return result;
}

const bracket = character => (character ? ({ "{": "\\{", "}": "\\}", "‖": "\\|", "⟨": "\\langle ", "⟩": "\\rangle " })[character] ?? character : ".");

export function latex(node) {
  if (!node) return "";
  const group = child => `{${latex(child).trim()}}`;
  const scripts = ({ sub, sup }) => `${sub ? `_${group(sub)}` : ""}${sup ? `^${group(sup)}` : ""}`;
  switch (node.type) {
    case "row": return node.children.map(latex).join("");
    case "run": return node.nor ? `\\text{${node.text.replace(/[{}\\]/g, "")}}` : letters(node.text);
    case "fraction": return node.barless ? `{${latex(node.num)} \\atop ${latex(node.den)}}` : node.slanted ? `${group(node.num)}/${group(node.den)}` : `\\frac${group(node.num)}${group(node.den)}`;
    case "script": return node.pre ? `{}${scripts(node)}${latex(node.base)}` : `${group(node.base)}${scripts(node)}`;
    case "radical": return `\\sqrt${node.degree && latex(node.degree).trim() ? `[${latex(node.degree).trim()}]` : ""}${group(node.radicand)}`;
    case "nary": return `${(commands[node.op] ?? node.op).trim()}${scripts(node)} ${latex(node.body)}`;
    case "func": {
      const name = latex(node.name).trim();
      return `${functions.test(name) ? `\\${name}` : name} ${latex(node.body)}`;
    }
    case "limit": {
      const base = latex(node.base).trim();
      return functions.test(base) ? `\\${base}${node.pos === "low" ? "_" : "^"}${group(node.lim)}` : `\\${node.pos === "low" ? "underset" : "overset"}${group(node.lim)}${group(node.base)}`;
    }
    case "delimiter": return `\\left${bracket(node.begChr)}${node.children.map(latex).join(node.sepChr || "|")}\\right${bracket(node.endChr)}`;
    case "matrix": return `\\begin{matrix}${node.rows.map(row => row.map(latex).join(" & ")).join(" \\\\ ")}\\end{matrix}`;
    case "eqArr": return `\\begin{aligned}${node.rows.map(latex).join(" \\\\ ")}\\end{aligned}`;
    case "accent": return `\\${accents[node.char] ?? "hat"}${group(node.base)}`;
    case "bar": return `\\${node.pos === "bot" ? "underline" : "overline"}${group(node.base)}`;
    case "groupChr": return `\\${node.pos === "bot" ? "underbrace" : "overbrace"}${group(node.base)}`;
    case "borderBox": return `\\boxed${group(node.base)}`;
    default: return node.base ? latex(node.base) : "";
  }
}
