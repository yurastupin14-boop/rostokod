/* Ростокод — интерпретатор учебного языка программирования с русскими ключевыми словами.
   Версия языка 1.1. Работает в браузере, не обращается к сети.
   Публичный интерфейс: window.Rostokod.run(исходник, { stdin, maxSteps }) → { output, error, errorLine, steps } */
(function (global) {
  "use strict";

  var KEYWORDS = {
    "вывод": 1, "если": 1, "то": 1, "иначе": 1, "конец": 1, "пока": 1, "повтори": 1, "раз": 1,
    "для": 1, "в": 1, "функция": 1, "верни": 1, "и": 1, "или": 1, "не": 1, "да": 1, "нет": 1, "раза": 1
  };

  var TOKEN_RE = /[ \t\r]+|#[^\n]*|\n|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\d+(?:\.\d+)?|[\p{L}_][\p{L}\p{N}_]*|\*\*|==|!=|<=|>=|[+\-*/%()<>,=\[\]]/yu;

  function RKError(message, line) {
    this.name = "RKError";
    this.message = message;
    this.line = line;
  }
  RKError.prototype = Object.create(Error.prototype);

  function ReturnSignal(value) { this.value = value; }

  /* ---------- Лексер ---------- */

  function unescape(s) {
    return s.replace(/\\(.)/g, function (_, c) { return c === "n" ? "\n" : c === "t" ? "\t" : c; });
  }

  function tokenize(src) {
    var tokens = [], line = 1, pos = 0, m;
    while (pos < src.length) {
      TOKEN_RE.lastIndex = pos;
      m = TOKEN_RE.exec(src);
      if (!m) {
        var bad = src.charAt(pos);
        throw new RKError(bad === '"' || bad === "'" ? "Не закрыты кавычки: текст должен заканчиваться той же кавычкой." : "Не понимаю символ «" + bad + "».", line);
      }
      var s = m[0];
      pos += s.length;
      if (s === "\n") { tokens.push({ type: "NL", value: s, line: line }); line++; continue; }
      if (s[0] === "#") continue;
      if (/[ \t\r]/.test(s[0])) continue;
      if (s[0] === '"' || s[0] === "'") tokens.push({ type: "STR", value: unescape(s.slice(1, -1)), line: line });
      else if (s[0] >= "0" && s[0] <= "9") tokens.push({ type: "NUM", value: parseFloat(s), line: line });
      else if (/^[\p{L}_]/u.test(s)) tokens.push(KEYWORDS.hasOwnProperty(s) ? { type: "KW", value: s, line: line } : { type: "ID", value: s, line: line });
      else tokens.push({ type: "OP", value: s, line: line });
    }
    tokens.push({ type: "EOF", value: "", line: line });
    return tokens;
  }

  /* ---------- Синтаксический разбор ---------- */

  function Parser(tokens) { this.t = tokens; this.i = 0; }
  Parser.prototype.peek = function (k) { return this.t[this.i + (k || 0)]; };
  Parser.prototype.next = function () { return this.t[this.i++]; };
  Parser.prototype.skipNL = function () { while (this.t[this.i].type === "NL") this.i++; };
  Parser.prototype.describe = function (tk) { return (tk.type === "EOF" || tk.type === "NL") ? "конец строки" : tk.value; };
  Parser.prototype.fail = function (msg, tk) { return new RKError("Здесь " + msg + ", а встретилось «" + this.describe(tk) + "».", tk.line); };
  Parser.prototype.expectKW = function (w) {
    var tk = this.t[this.i];
    if (tk.type !== "KW" || tk.value !== w) throw this.fail("нужно слово «" + w + "»", tk);
    this.i++;
  };
  Parser.prototype.expectOP = function (o) {
    var tk = this.t[this.i];
    if (tk.type !== "OP" || tk.value !== o) throw this.fail("нужен знак «" + o + "»", tk);
    this.i++;
  };
  Parser.prototype.expectID = function () {
    var tk = this.t[this.i];
    if (tk.type !== "ID") throw this.fail("нужно имя (например, сумма или имя_ученика)", tk);
    this.i++;
    return tk.value;
  };
  Parser.prototype.endOfStatement = function () {
    var tk = this.peek();
    if (tk.type === "NL" || tk.type === "EOF") return;
    if (tk.type === "KW" && tk.value === "конец") return;
    throw this.fail("после команды должен быть переход на новую строку", tk);
  };

  Parser.prototype.program = function () {
    var body = [];
    this.skipNL();
    while (this.peek().type !== "EOF") { body.push(this.statement()); this.skipNL(); }
    return { k: "program", body: body };
  };

  /* Читает команды до ключевого слова из stop, не забирая его. */
  Parser.prototype.block = function (stop, allowEmpty) {
    var body = [], opener = this.t[Math.max(this.i - 1, 0)];
    this.skipNL();
    for (;;) {
      var tk = this.peek();
      if (tk.type === "EOF") throw new RKError("Не хватает слова «конец»: каждый блок (если, пока, повтори, для, функция) нужно закрыть.", tk.line);
      if (tk.type === "KW" && stop[tk.value]) break;
      body.push(this.statement());
      this.skipNL();
    }
    if (body.length === 0 && !allowEmpty) throw new RKError("Пустой блок: между заголовком и словом «" + tk.value + "» нужна хотя бы одна команда.", opener.line);
    return body;
  };

  /* Читает команды до слова «конец» и забирает его. */
  Parser.prototype.closedBlock = function (allowEmpty) {
    var body = this.block({ "конец": 1 }, allowEmpty);
    this.next();
    return body;
  };

  Parser.prototype.statement = function () {
    var tk = this.peek();
    if (tk.type === "KW") {
      switch (tk.value) {
        case "если": return this.ifStatement();
        case "пока":
          this.next();
          var test = this.expr();
          this.expectKW("то");
          return { k: "while", test: test, body: this.closedBlock(), line: tk.line };
        case "повтори":
          this.next();
          var count = this.expr();
          var rw = this.next();
          if (!(rw.type === "KW" && (rw.value === "раз" || rw.value === "раза"))) throw this.fail("нужно слово «раз» или «раза» (например: повтори 5 раз)", rw);
          return { k: "repeat", count: count, body: this.closedBlock(), line: tk.line };
        case "для":
          this.next();
          var name = this.expectID();
          this.expectKW("в");
          var seq = this.expr();
          return { k: "for", name: name, seq: seq, body: this.closedBlock(), line: tk.line };
        case "функция": {
          this.next();
          var fname = this.expectID();
          this.expectOP("(");
          var params = [];
          if (!(this.peek().type === "OP" && this.peek().value === ")")) {
            params.push(this.expectID());
            while (this.peek().type === "OP" && this.peek().value === ",") { this.next(); params.push(this.expectID()); }
          }
          this.expectOP(")");
          for (var p = 0; p < params.length; p++) {
            for (var q = 0; q < params.length; q++) {
              if (p !== q && params[p] === params[q]) throw new RKError("Параметр «" + params[p] + "» указан в функции дважды.", tk.line);
            }
          }
          return { k: "func", name: fname, params: params, body: this.closedBlock(true), line: tk.line };
        }
        case "верни": {
          this.next();
          var t2 = this.peek(), value = null;
          if (!(t2.type === "NL" || t2.type === "EOF" || (t2.type === "KW" && t2.value === "конец"))) value = this.expr();
          this.endOfStatement();
          return { k: "return", value: value, line: tk.line };
        }
        case "вывод": {
          this.next();
          var args = [this.expr()];
          while (this.peek().type === "OP" && this.peek().value === ",") { this.next(); args.push(this.expr()); }
          this.endOfStatement();
          return { k: "print", args: args, line: tk.line };
        }
        default:
          throw new RKError("Слово «" + tk.value + "» не может начинать команду.", tk.line);
      }
    }
    if (tk.type === "ID") {
      var nt = this.peek(1);
      if (nt.type === "OP" && nt.value === "=") {
        this.next(); this.next();
        var e = this.expr();
        this.endOfStatement();
        return { k: "assign", name: tk.value, expr: e, line: tk.line };
      }
      if (nt.type === "OP" && nt.value === "(") {
        var call = this.postfix();
        this.endOfStatement();
        if (call.k !== "call") throw new RKError("Не понимаю команду, которая начинается с «" + tk.value + "».", tk.line);
        return { k: "expr", expr: call, line: tk.line };
      }
      throw new RKError("Не понимаю команду, которая начинается с «" + tk.value + "». Чтобы сохранить значение, напишите: " + tk.value + " = …", tk.line);
    }
    throw this.fail("нужна команда (вывод, если, пока, повтори, для, функция или имя = значение)", tk);
  };

  Parser.prototype.ifStatement = function () {
    var tk = this.next();
    var branches = [], other = null;
    var test = this.expr();
    this.expectKW("то");
    branches.push({ test: test, body: this.block({ "иначе": 1, "конец": 1 }) });
    while (this.peek().type === "KW" && this.peek().value === "иначе") {
      this.next();
      if (this.peek().type === "KW" && this.peek().value === "если") {
        this.next();
        var t = this.expr();
        this.expectKW("то");
        branches.push({ test: t, body: this.block({ "иначе": 1, "конец": 1 }) });
      } else {
        other = this.block({ "конец": 1 });
        break;
      }
    }
    this.expectKW("конец");
    return { k: "if", branches: branches, other: other, line: tk.line };
  };

  /* ---------- Выражения ---------- */

  function binop(op, left, right, line) { return { k: "binop", op: op, left: left, right: right, line: line }; }

  Parser.prototype.expr = function () { return this.orExpr(); };

  Parser.prototype.orExpr = function () {
    var left = this.andExpr();
    while (this.peek().type === "KW" && this.peek().value === "или") { var tk = this.next(); left = binop("или", left, this.andExpr(), tk.line); }
    return left;
  };
  Parser.prototype.andExpr = function () {
    var left = this.notExpr();
    while (this.peek().type === "KW" && this.peek().value === "и") { var tk = this.next(); left = binop("и", left, this.notExpr(), tk.line); }
    return left;
  };
  Parser.prototype.notExpr = function () {
    if (this.peek().type === "KW" && this.peek().value === "не") { var tk = this.next(); return { k: "unop", op: "не", expr: this.notExpr(), line: tk.line }; }
    return this.comparison();
  };
  Parser.prototype.isCompareOp = function (tk) {
    return (tk.type === "OP" && /^(==|!=|<=|>=|<|>)$/.test(tk.value)) || (tk.type === "KW" && (tk.value === "в" || tk.value === "не"));
  };
  Parser.prototype.comparison = function () {
    var left = this.additive(), tk = this.peek(), op = null;
    if (tk.type === "OP" && /^(==|!=|<=|>=|<|>)$/.test(tk.value)) { op = tk.value; this.next(); }
    else if (tk.type === "KW" && tk.value === "в") { op = "в"; this.next(); }
    else if (tk.type === "KW" && tk.value === "не" && this.peek(1).type === "KW" && this.peek(1).value === "в") { op = "не в"; this.next(); this.next(); }
    if (!op) return left;
    var right = this.additive();
    if (this.isCompareOp(this.peek())) throw new RKError("В одном сравнении должен быть один знак. Два условия объединяют словами «и» или «или».", this.peek().line);
    return binop(op, left, right, tk.line);
  };
  Parser.prototype.additive = function () {
    var left = this.multiplicative();
    while (this.peek().type === "OP" && (this.peek().value === "+" || this.peek().value === "-")) { var tk = this.next(); left = binop(tk.value, left, this.multiplicative(), tk.line); }
    return left;
  };
  Parser.prototype.multiplicative = function () {
    var left = this.unary();
    while (this.peek().type === "OP" && (this.peek().value === "*" || this.peek().value === "/" || this.peek().value === "%")) { var tk = this.next(); left = binop(tk.value, left, this.unary(), tk.line); }
    return left;
  };
  Parser.prototype.unary = function () {
    if (this.peek().type === "OP" && this.peek().value === "-") { var tk = this.next(); return { k: "unop", op: "-", expr: this.unary(), line: tk.line }; }
    return this.power();
  };
  Parser.prototype.power = function () {
    var base = this.postfix();
    if (this.peek().type === "OP" && this.peek().value === "**") { var tk = this.next(); return binop("**", base, this.unary(), tk.line); }
    return base;
  };
  Parser.prototype.postfix = function () {
    var node = this.primary();
    for (;;) {
      if (this.peek().type === "OP" && this.peek().value === "(") {
        var tk = this.next(), args = [];
        if (!(this.peek().type === "OP" && this.peek().value === ")")) {
          args.push(this.expr());
          while (this.peek().type === "OP" && this.peek().value === ",") { this.next(); args.push(this.expr()); }
        }
        this.expectOP(")");
        node = { k: "call", callee: node, args: args, line: tk.line };
      } else if (this.peek().type === "OP" && this.peek().value === "[") {
        var tk2 = this.next(), index = this.expr();
        this.expectOP("]");
        node = { k: "index", seq: node, index: index, line: tk2.line };
      } else break;
    }
    return node;
  };
  Parser.prototype.primary = function () {
    var tk = this.next();
    if (tk.type === "NUM") return { k: "num", value: tk.value, line: tk.line };
    if (tk.type === "STR") return { k: "str", value: tk.value, line: tk.line };
    if (tk.type === "ID") return { k: "var", name: tk.value, line: tk.line };
    if (tk.type === "KW" && (tk.value === "да" || tk.value === "нет")) return { k: "bool", value: tk.value === "да", line: tk.line };
    if (tk.type === "OP" && tk.value === "(") { var e = this.expr(); this.expectOP(")"); return e; }
    if (tk.type === "OP" && tk.value === "[") {
      var items = [];
      if (!(this.peek().type === "OP" && this.peek().value === "]")) {
        items.push(this.expr());
        while (this.peek().type === "OP" && this.peek().value === ",") { this.next(); items.push(this.expr()); }
      }
      this.expectOP("]");
      return { k: "list", items: items, line: tk.line };
    }
    if (tk.type === "KW") throw new RKError("Слово «" + tk.value + "» нельзя использовать в выражении.", tk.line);
    throw this.fail("нужно число, текст, имя переменной или «(»", tk);
  };

  /* ---------- Значения и типы ---------- */

  function contains(a,b,seen){if(a===b)return true;if(!Array.isArray(a)||seen.has(a))return false;seen.add(a);return a.some(x=>contains(x,b,seen))}
  function typeName(v) {
    if (v === null) return "ничего";
    if (typeof v === "boolean") return "да или нет";
    if (typeof v === "number") return "число";
    if (typeof v === "string") return "текст";
    if (Array.isArray(v)) return "список";
    if (v.__fn) return "функция";
    return "неизвестно что";
  }
  function formatNumber(n) {
    if (!isFinite(n)) return "бесконечность";
    if (Number.isInteger(n)) return String(n);
    return String(Math.round(n * 1e10) / 1e10);
  }
  function format(v) {
    if (v === null) return "ничего";
    if (typeof v === "boolean") return v ? "да" : "нет";
    if (typeof v === "number") return formatNumber(v);
    if (typeof v === "string") return v;
    if (Array.isArray(v)) return "[" + v.map(function (x) { return typeof x === "string" ? JSON.stringify(x) : format(x); }).join(", ") + "]";
    if (v.__fn) return "функция " + v.name;
    return String(v);
  }
  function sameType(a, b) {
    if (Array.isArray(a) && Array.isArray(b)) return true;
    return typeof a === typeof b;
  }
  function equal(a, b) {
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) return false;
      for (var i = 0; i < a.length; i++) { if (!equal(a[i], b[i])) return false; }
      return true;
    }
    return sameType(a, b) && a === b;
  }

  /* ---------- Окружение ---------- */

  function Env(parent) { this.vars = Object.create(null); this.parent = parent || null; }
  Env.prototype.get = function (name, line) {
    for (var e = this; e; e = e.parent) { if (name in e.vars) return e.vars[name]; }
    throw new RKError("Не знаю, что такое «" + name + "». Создайте переменную раньше или проверьте, нет ли опечатки.", line);
  };
  /* Присваивание всегда работает с текущей областью видимости: переменная, созданная внутри функции, видна только в ней. */
  Env.prototype.set = function (name, value) { this.vars[name] = value; };
  Env.prototype.define = function (name, value) { this.vars[name] = value; };

  /* ---------- Интерпретатор ---------- */

  function Interpreter(options) {
    this.out = [];
    this.outLength = 0;
    this.steps = 0;
    this.depth = 0;
    this.maxSteps = options.maxSteps || 200000;
    this.maxOutput = 60000;
    this.maxDepth = 200;
    this.stdin = String(options.stdin == null ? "" : options.stdin).replace(/\r\n?/g, "\n").split("\n");
    if (this.stdin.length === 1 && this.stdin[0] === "") this.stdin = [];
    this.stdinPos = 0;
  }

  Interpreter.prototype.write = function (text, line) {
    this.out.push(text);
    this.outLength += text.length;
    if (this.outLength > this.maxOutput) throw new RKError("Программа выводит слишком много текста и остановлена. Проверьте, не попал ли «вывод» в бесконечный цикл.", line);
  };

  Interpreter.prototype.checkNumber = function (v, what, line) {
    if (typeof v !== "number") throw new RKError(what + " должен быть числом, а получилось «" + typeName(v) + "».", line);
    if (!isFinite(v)) throw new RKError("Получилось слишком большое число.", line);
    return v;
  };

  Interpreter.prototype.evalBinary = function (node, env) {
    var op = node.op, line = node.line, l, r;
    if (op === "и" || op === "или") {
      l = this.eval(node.left, env);
      if (typeof l !== "boolean") throw new RKError("Слева от «" + op + "» должно быть да или нет, а получилось «" + typeName(l) + "».", line);
      if (op === "и" && l === false) return false;
      if (op === "или" && l === true) return true;
      r = this.eval(node.right, env);
      if (typeof r !== "boolean") throw new RKError("Справа от «" + op + "» должно быть да или нет, а получилось «" + typeName(r) + "».", line);
      return r;
    }
    l = this.eval(node.left, env);
    r = this.eval(node.right, env);
    var bad = function (hint) { return new RKError("Нельзя применить «" + op + "» к «" + typeName(l) + "» и «" + typeName(r) + "»." + (hint ? " " + hint : ""), line); };
    switch (op) {
      case "+":
        if (typeof l === "number" && typeof r === "number") { this.checkNumber(l + r, "Результат", line); return l + r; }
        if (typeof l === "string" && typeof r === "string"){if(l.length+r.length>100000)throw new RKError("Текст слишком длинный.",node.line);return l+r;}
        if (Array.isArray(l) && Array.isArray(r)) if(l.length+r.length>100000)throw new RKError("Список слишком велик.",node.line);return l.concat(r);
        if ((typeof l === "string" || typeof r === "string") && (typeof l === "number" || typeof r === "number")) throw bad("Чтобы соединить текст с числом, превратите число в текст: в_строку(число).");
        throw bad();
      case "-": return this.checkNumber(this.checkNumber(l, "Левая часть вычитания", line) - this.checkNumber(r, "Правая часть вычитания", line), "Результат", line);
      case "*":
        if (typeof l === "number" && typeof r === "number") return this.checkNumber(l * r, "Результат", line);
        if (typeof l === "string" && typeof r === "number") { this.checkNumber(r, "Число повторений", line); if (r < 0 || !Number.isInteger(r)) throw bad("Текст можно повторить только целым неотрицательным числом."); if(l.length*r>100000||r>100000)throw new RKError("Слишком длинный текст.",node.line);return new Array(r + 1).join(l); }
        throw bad("Умножать можно числа, а текст — только на число повторений.");
      case "/":
        this.checkNumber(l, "Делимое", line); this.checkNumber(r, "Делитель", line);
        if (r === 0) throw new RKError("Делить на ноль нельзя.", line);
        return this.checkNumber(l / r, "Результат", line);
      case "%":
        this.checkNumber(l, "Левая часть", line); this.checkNumber(r, "Делитель", line);
        if (r === 0) throw new RKError("Делить на ноль нельзя.", line);
        return l % r;
      case "**": return this.checkNumber(Math.pow(this.checkNumber(l, "Основание", line), this.checkNumber(r, "Показатель", line)), "Результат", line);
      case "==": return equal(l, r);
      case "!=": return !equal(l, r);
      case "<": case ">": case "<=": case ">=":
        if ((typeof l === "number" && typeof r === "number") || (typeof l === "string" && typeof r === "string")) {
          if (op === "<") return l < r; if (op === ">") return l > r; if (op === "<=") return l <= r; return l >= r;
        }
        throw bad("Сравнивать знаком «" + op + "» можно два числа или два текста.");
      case "в": case "не в":
        var found;
        if (Array.isArray(r)) { found = r.some(function (x) { return equal(x, l); }); }
        else if (typeof r === "string" && typeof l === "string") found = r.indexOf(l) !== -1;
        else throw bad("После слова «в» должен быть список или текст.");
        return op === "в" ? found : !found;
    }
    throw new RKError("Неизвестная операция «" + op + "».", line);
  };

  Interpreter.prototype.callFunction = function (fn, args, line) {
    if (args.length !== fn.params.length) {
      throw new RKError("Функция «" + fn.name + "» ожидает " + fn.params.length + " " + this.plural(fn.params.length, ["аргумент", "аргумента", "аргументов"]) + ", а передано " + args.length + ".", line);
    }
    if (++this.depth > this.maxDepth) throw new RKError("Функции вызывают друг друга слишком глубоко. Проверьте, есть ли в рекурсии условие остановки.", line);
    var env = new Env(fn.env);
    for (var i = 0; i < fn.params.length; i++) env.define(fn.params[i], args[i]);
    try {
      this.execBlock(fn.body, env);
      return null;
    } catch (e) {
      if (e instanceof ReturnSignal) return e.value;
      throw e;
    } finally {
      this.depth--;
    }
  };

  Interpreter.prototype.plural = function (n, forms) {
    var m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return forms[0];
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return forms[1];
    return forms[2];
  };

  Interpreter.prototype.callBuiltin = function (name, args, line) {
    var self = this;
    function arity(n) {
      var one = n === 1;
      if (args.length !== n) throw new RKError("Функция «" + name + "» ожидает " + n + " " + self.plural(n, ["аргумент", "аргумента", "аргументов"]) + ", а передано " + args.length + ".", line);
    }
    function num(i, what) { return self.checkNumber(args[i], what, line); }
    switch (name) {
      case "ввод": {
        if (args.length > 1) arity(1);
        if (args.length === 1 && typeof args[0] !== "string") throw new RKError("В скобках у «ввод» должен быть текст-подсказка.", line);
        if (this.stdinPos >= this.stdin.length) throw new RKError("Программа ждёт ввод, но строки ввода закончились. Добавьте строку в поле «Ввод» (по одной строке на каждый запрос) и запустите снова.", line);
        return this.stdin[this.stdinPos++];
      }
      case "длина": {
        arity(1);
        if (typeof args[0] === "string" || Array.isArray(args[0])) return args[0].length;
        throw new RKError("В скобках у «длина» должен быть текст или список, а получилось «" + typeName(args[0]) + "».", line);
      }
      case "в_число": {
        arity(1);
        var s = String(args[0]).replace(/^\s+|\s+$/g, "").replace(",", ".");
        if (s === "") throw new RKError("в_число получила пустой текст.", line);
        var n = Number(s);
        if (!isFinite(n) || !/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) throw new RKError("Не удалось превратить «" + args[0] + "» в число.", line);
        return n;
      }
      case "в_строку": arity(1); return format(args[0]);
      case "число_ли": {
        arity(1);
        if (typeof args[0] === "number") return true;
        if (typeof args[0] !== "string") return false;
        return /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(String(args[0]).replace(/^\s+|\s+$/g, "").replace(",", "."));
      }
      case "округли": {
        if (args.length === 1) return Math.round(num(0, "Число в скобках"));
        arity(2);
        var d = num(1, "Количество знаков");
        if (!Number.isInteger(d) || d < 0 || d > 10) throw new RKError("Количество знаков после запятой должно быть целым числом от 0 до 10.", line);
        var f = Math.pow(10, d);
        return Math.round(num(0, "Число в скобках") * f) / f;
      }
      case "корень": {
        arity(1);
        var x = num(0, "Число в скобках");
        if (x < 0) throw new RKError("Корень можно извлечь только из неотрицательного числа.", line);
        return Math.sqrt(x);
      }
      case "модуль": arity(1); return Math.abs(num(0, "Число в скобках"));
      case "целое": arity(1); return Math.floor(num(0, "Число в скобках"));
      case "случайное": {
        arity(1);
        var k = num(0, "Граница");
        if (!Number.isInteger(k) || k <= 0) throw new RKError("случайное(n) ждёт целое положительное число: результат будет от 0 до n − 1.", line);
        return Math.floor(Math.random() * k);
      }
      case "минимум": arity(2); return Math.min(num(0, "Первое число"), num(1, "Второе число"));
      case "максимум": arity(2); return Math.max(num(0, "Первое число"), num(1, "Второе число"));
      case "диапазон": {
        if (args.length === 2) return this.makeRange(num(0, "Начало"), num(1, "Конец"), 1, line);
        arity(3);
        return this.makeRange(num(0, "Начало"), num(1, "Конец"), num(2, "Шаг"), line);
      }
      case "сумма": {
        arity(1);
        if (!Array.isArray(args[0])) throw new RKError("В скобках у «сумма» должен быть список чисел.", line);
        var total = 0;
        for (var i = 0; i < args[0].length; i++) { if (typeof args[0][i] !== "number") throw new RKError("В списке для «сумма» должно быть только числа.", line); total += args[0][i]; }
        return this.checkNumber(total, "Сумма", line);
      }
      case "добавить": {
        arity(2);
        if (!Array.isArray(args[0])) throw new RKError("Первым аргументом «добавить» должен быть список.", line);
        if(args[0].length>=100000||Array.isArray(args[1])&&contains(args[1],args[0],new Set()))throw new RKError("Слишком большой список или ссылка на себя.",line);
        args[0].push(args[1]);
        return null;
      }
      case "сортировать": {
        arity(1);
        if (!Array.isArray(args[0])) throw new RKError("В скобках у «сортировать» должен быть список.", line);
        var a = args[0], numbers = a.every(function (v) { return typeof v === "number"; }), strings = a.every(function (v) { return typeof v === "string"; });
        if (!numbers && !strings) throw new RKError("Сортировать можно список только из чисел или только из текстов.", line);
        a.sort(function (x, y) { return x < y ? -1 : x > y ? 1 : 0; });
        return null;
      }
      case "соединить": {
        arity(2);
        if (!Array.isArray(args[0]) || typeof args[1] !== "string") throw new RKError("соединить(список, разделитель): первым должен быть список, вторым — текст-разделитель.", line);
        return args[0].map(format).join(args[1]);
      }
    }
    return undefined;
  };

  Interpreter.prototype.makeRange = function (a, b, step, line) {
    if (!Number.isInteger(a) || !Number.isInteger(b) || !Number.isInteger(step) || step === 0) throw new RKError("диапазон ждёт целые числа, а шаг не должен быть нулём.", line);
    var out = [];
    if (step > 0) { for (var i = a; i < b; i += step) { out.push(i); if (out.length > 100000) throw new RKError("Список в диапазоне получился слишком большим.", line); } }
    else { for (var j = a; j > b; j += step) { out.push(j); if (out.length > 100000) throw new RKError("Список в диапазоне получился слишком большим.", line); } }
    return out;
  };

  Interpreter.prototype.eval = function (node, env) {
    var v;
    switch (node.k) {
      case "num": return node.value;
      case "str": return node.value;
      case "bool": return node.value;
      case "var": return env.get(node.name, node.line);
      case "list": {
        var items = [];
        for (var i = 0; i < node.items.length; i++) items.push(this.eval(node.items[i], env));
        return items;
      }
      case "binop": return this.evalBinary(node, env);
      case "unop":
        v = this.eval(node.expr, env);
        if (node.op === "не") {
          if (typeof v !== "boolean") throw new RKError("После «не» должно быть да или нет, а получилось «" + typeName(v) + "».", node.line);
          return !v;
        }
        return this.checkNumber(-this.checkNumber(v, "Число после знака «−»", node.line), "Результат", node.line);
      case "index": {
        var seq = this.eval(node.seq, env), idx = this.eval(node.index, env);
        if (typeof seq === "string" || Array.isArray(seq)) {
          if (typeof idx !== "number" || !Number.isInteger(idx)) throw new RKError("В квадратных скобках должен быть целый номер элемента.", node.line);
          var real = idx < 0 ? seq.length + idx : idx;
          if (real < 0 || real >= seq.length) throw new RKError("Элемента с номером " + idx + " нет: всего элементов — " + seq.length + ". Нумерация начинается с 0.", node.line);
          return seq[real];
        }
        throw new RKError("В квадратных скобках можно указать номер элемента только у списка или текста, а получилось «" + typeName(seq) + "».", node.line);
      }
      case "call": {
        if (node.callee.k !== "var") throw new RKError("Вызвать можно только функцию по имени.", node.line);
        var name = node.callee.name, args = [];
        for (var a = 0; a < node.args.length; a++) args.push(this.eval(node.args[a], env));
        var found = null;
        for (var e = env; e; e = e.parent) { if (name in e.vars) { found = e.vars[name]; break; } }
        if (found !== null) {
          if (found && found.__fn) return this.callFunction(found, args, node.line);
          throw new RKError("«" + name + "» — это не функция, а «" + typeName(found) + "». Вызвать со скобками можно только функцию.", node.line);
        }
        var result = this.callBuiltin(name, args, node.line);
        if (result === undefined) throw new RKError("Не знаю функции «" + name + "». Список встроенных функций — в справочнике.", node.line);
        return result;
      }
    }
    throw new RKError("Не удалось вычислить выражение.", node.line);
  };

  Interpreter.prototype.test = function (node, env, what) {
    var v = this.eval(node, env);
    if (typeof v !== "boolean") throw new RKError(what + " должно быть да или нет, а получилось «" + typeName(v) + "». Используйте сравнение, например: счёт < 10.", node.line);
    return v;
  };

  Interpreter.prototype.execBlock = function (body, env) {
    for (var i = 0; i < body.length; i++) this.exec(body[i], env);
  };

  Interpreter.prototype.exec = function (node, env) {
    if (++this.steps > this.maxSteps) throw new RKError("Программа выполняется слишком долго и остановлена после " + this.maxSteps + " шагов. Проверьте условие цикла «пока»: оно должно когда-нибудь стать ложным.", node.line);
    var v, i;
    switch (node.k) {
      case "assign": env.set(node.name, this.eval(node.expr, env)); return;
      case "expr": this.eval(node.expr, env); return;
      case "print": {
        var parts = [];
        for (i = 0; i < node.args.length; i++) parts.push(format(this.eval(node.args[i], env)));
        this.write(parts.join(" ") + "\n", node.line);
        return;
      }
      case "if": {
        for (i = 0; i < node.branches.length; i++) {
          if (this.test(node.branches[i].test, env, "Условие после «если»")) { this.execBlock(node.branches[i].body, env); return; }
        }
        if (node.other) this.execBlock(node.other, env);
        return;
      }
      case "while":
        while (this.test(node.test, env, "Условие после «пока»")) {
          if(this.note && node.k!=="for")this.note(node,env,"iteration"); this.execBlock(node.body, env);
          if (++this.steps > this.maxSteps) throw new RKError("Программа выполняется слишком долго и остановлена после " + this.maxSteps + " шагов. Проверьте условие цикла «пока»: оно должно когда-нибудь стать ложным.", node.line);
        }
        return;
      case "repeat": {
        var times = this.eval(node.count, env);
        if (typeof times !== "number" || !Number.isInteger(times) || times < 0) throw new RKError("После «повтори» должно быть целое неотрицательное число раз, а получилось «" + typeName(times) + "».", node.line);
        for (i = 0; i < times; i++) {
          if(this.note && node.k!=="for")this.note(node,env,"iteration"); this.execBlock(node.body, env);
          if (++this.steps > this.maxSteps) throw new RKError("Программа выполняется слишком долго и остановлена после " + this.maxSteps + " шагов.", node.line);
        }
        return;
      }
      case "for": {
        var seq = this.eval(node.seq, env), list;
        if (Array.isArray(seq)) list = seq.slice();
        else if (typeof seq === "string") list = seq.split("");
        else throw new RKError("После «для " + node.name + " в» должен быть список или текст, а получилось «" + typeName(seq) + "».", node.line);
        for (i = 0; i < list.length; i++) {
          env.set(node.name, list[i]); if(this.note)this.note(node,env,"iteration");
          if(this.note && node.k!=="for")this.note(node,env,"iteration"); this.execBlock(node.body, env);
          if (++this.steps > this.maxSteps) throw new RKError("Программа выполняется слишком долго и остановлена после " + this.maxSteps + " шагов.", node.line);
        }
        return;
      }
      case "func":
        env.set(node.name, { __fn: true, name: node.name, params: node.params, body: node.body, env: env });
        return;
      case "return":
        v = node.value ? this.eval(node.value, env) : null;
        if (this.depth === 0) throw new RKError("Команда «верни» работает только внутри функции.", node.line);
        throw new ReturnSignal(v);
    }
    throw new RKError("Не удалось выполнить команду.", node.line);
  };

  /* ---------- Публичный интерфейс ---------- */

  var API = {
    version: "1.1",
    keywords: Object.keys(KEYWORDS),
    tokenize: tokenize,
    parse: function (source) { return new Parser(tokenize(source)).program(); },
    format: format,
    run: function (source, options) {
      options = options || {};
      var result = { output: "", error: null, errorLine: null, steps: 0 };
      var interp = null;
      try {
        var ast = API.parse(source);
        interp = new Interpreter({ stdin: options.stdin || "", maxSteps: options.maxSteps || 200000 });
        if(options.trace) {
          result.frames=[];
          const note=(n,e,label)=>{
            if(result.frames.length>=500){result.truncated=true;return}
            const vars=Object.create(null);
            for(let ctx=e;ctx;ctx=ctx.parent) for(const k of Object.keys(ctx.vars).slice(0,24)){
              const v=ctx.vars[k];
              if(k in vars || v?.__fn)continue;
              vars[k]=Array.isArray(v)?v.slice(0,24).map(x=>Array.isArray(x)?"[…]":typeof x==="number"?x:format(x).slice(0,30)):typeof v==="number"?v:format(v).slice(0,80)
            }
            result.frames.push({line:n.line,vars,label,depth:interp.depth,out:interp.outLength})
          };
          const exec=interp.exec;
          interp.exec=function(n,e){
            const simple=["assign","print","expr","func"].includes(n.k);
            if(!simple)note(n,e,n.k);
            const r=exec.call(this,n,e);
            if(simple)note(n,e,n.k);
            return r
          };
          interp.note=note
        }
        interp.execBlock(ast.body, new Env(null));
        result.steps = interp.steps;
        result.output = interp.out.join("");
      } catch (e) {
        if (e instanceof RKError) {
          result.error = e.message;
          result.errorLine = e.line;
        } else if (e instanceof RangeError) {
          result.error = "Функции вызывают друг друга слишком глубоко. Проверьте условие остановки рекурсии.";
        } else {
          throw e;
        }
        if (interp) { result.steps = interp.steps; result.output = interp.out.join(""); }
      }
      return result;
    }
  };

  global.Rostokod = API;
})(typeof window !== "undefined" ? window : this);

// Python 3 generation from the parser tree. Only identifiers in the source language are emitted.
(function(R){
R.python=function(source){
 const tree=R.parse(source), lines=[], helpers=new Set(), defined=new Set();
 const pyName=s=>/^[а-яёА-ЯЁ][а-яёА-ЯЁ0-9_]*$/u.test(s)?s:'rk_'+s;
 const defs={
 fmt:`import json
def fmt(x):
    if isinstance(x, bool): return 'да' if x else 'нет'
    if x is None: return 'ничего'
    if isinstance(x, list): return '[' + ', '.join(json.dumps(i, ensure_ascii=False) if isinstance(i,str) else fmt(i) for i in x) + ']'
    if isinstance(x,float): return str(int(x)) if x.is_integer() else str(round(x,10))
    return str(x)`,
 num:`def num(s):
    n = float(str(s).replace(',', '.'))
    return int(n) if n.is_integer() else n`,
 isnum:`def isnum(s):
    import re
    return type(s) in (int,float) or isinstance(s,str) and bool(re.fullmatch(r'[+-]?(?:[0-9]+[.,]?[0-9]*|[.,][0-9]+)(?:[eE][+-]?[0-9]+)?',s.strip()))`,
 rnd:`def rnd(x, d=0):
    return math.floor(x*10**d+0.5)/10**d if d else math.floor(x+0.5)`,
 mod:`def mod(a,b):
    return a % b if a*b>=0 else -(abs(a)%abs(b)) if a<0 else abs(a)%abs(b)`
 };
 const use=k=>{helpers.add(k);return k};
 const alias={длина:'len',минимум:'min',максимум:'max',сумма:'sum'};
 function x(e){
   switch(e.k){
    case 'str':case 'num':return JSON.stringify(e.value);
    case 'var':return pyName(e.name);
    case 'bool':return e.value?'True':'False';
    case 'index':return x(e.seq)+'['+x(e.index)+']';
    case 'list':return '['+e.items.map(x).join(', ')+']';
    case 'unop':return '('+(e.op==='не'?'not ':'-')+x(e.expr)+')';
    case 'binop':{
     const a=x(e.left),b=x(e.right);
     if(e.op==='%')return use('mod')+'('+a+', '+b+')';
     return '('+a+' '+({'и':'and','или':'or','в':'in','не в':'not in'}[e.op]||e.op)+' '+b+')'
    }
    case 'call':{
     let n=e.callee.name, a=e.args.map(x), v=a.join(', ');
     if(!n)throw Error('Вызов без имени');
     if(defined.has(n))return pyName(n)+'('+v+')';
     switch(n){
     case 'ввод':return 'input()';
     case 'диапазон':return 'list(range('+v+'))';
     case 'сортировать':return a[0]+'.sort()';
     case 'добавить':return a[0]+'.append('+a[1]+')';
     case 'соединить':return a[1]+'.join(map('+use('fmt')+', '+a[0]+'))';
     case 'случайное':use('random');return 'random.randrange('+v+')';
     case 'целое':case 'корень':use('math');return 'math.'+(n==='целое'?'floor':'sqrt')+'('+v+')';
     case 'округли':use('math');return use('rnd')+'('+v+')';
     case 'модуль':return 'abs('+v+')';
     case 'в_строку':case 'в_число':case 'число_ли':return use({'в_строку':'fmt','в_число':'num','число_ли':'isnum'}[n])+'('+v+')';
     }
     return (Object.hasOwn(alias,n)?alias[n]:pyName(n))+'('+v+')'
    }
   }
 }
 function block(nodes,d){
  const say=t=>lines.push('    '.repeat(d)+t);
  if(!nodes.length)say('pass');
  for(const n of nodes){
   switch(n.k){
    case 'assign':say(pyName(n.name)+' = '+x(n.expr));break;
    case 'print':say('print('+n.args.map(a=>use('fmt')+'('+x(a)+')').join(', ')+')');break;
    case 'expr':say(x(n.expr));break;
    case 'return':say('return '+(n.value?x(n.value):'None'));break;
    case 'if':n.branches.forEach((b,i)=>{say((i?'elif ':'if ')+x(b.test)+':');block(b.body,d+1)});if(n.other){say('else:');block(n.other,d+1)}break;
    case 'func':defined.add(n.name);say('def '+pyName(n.name)+'('+n.params.map(pyName).join(', ')+'):');block(n.body,d+1);break;
    case 'repeat':say('for _ in range('+x(n.count)+'):');block(n.body,d+1);break;
    case 'while':say('while '+x(n.test)+':');block(n.body,d+1);break;
    case 'for':say('for '+pyName(n.name)+' in list('+x(n.seq)+'):');block(n.body,d+1);break;
   }
  }
 }
 block(tree.body,0);
 return [...helpers].map(k=>defs[k]||'import '+k).join('\n')
    + '\n\n# Программа\n'+lines.join('\n')+'\n'
}
})(typeof window!=='undefined'?window.Rostokod:this.Rostokod);
