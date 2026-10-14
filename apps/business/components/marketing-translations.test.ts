import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import ts from "typescript";
import { marketingKazakh } from "./marketing-translations";

describe("marketing translation coverage", () => {
  for (const name of ["marketing-home", "marketing-faq", "marketing-navigation", "marketing-subpage", "marketing-hero-example", "marketing-showcase", "marketing-demos", "marketing-story", "marketing-sections", "marketing-industries", "marketing-overview", "loyalty-demo"]) {
    test(`${name} has a Kazakh translation for every static translation key`, () => {
      const source = readFileSync(resolve("components", `${name}.tsx`), "utf8");
      const file = ts.createSourceFile(`${name}.tsx`, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const missing: string[] = [];
      function visit(node: ts.Node) {
        if (name === "marketing-faq" && ts.isVariableDeclaration(node) && node.name.getText(file) === "questions") {
          const collect = (item: ts.Node) => {
            if (ts.isStringLiteral(item) && !marketingKazakh[item.text]?.trim()) missing.push(item.text);
            ts.forEachChild(item, collect);
          };
          if (node.initializer) collect(node.initializer);
        }
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "t" && ts.isStringLiteral(node.arguments[0])) {
          const key = node.arguments[0].text;
          if (!marketingKazakh[key]?.trim()) missing.push(key);
        }
        ts.forEachChild(node, visit);
      }
      visit(file);
      expect(missing).toEqual([]);
    });
  }
});
