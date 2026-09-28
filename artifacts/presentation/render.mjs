import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";

const dir = path.dirname(fileURLToPath(import.meta.url));
const html = path.join(dir, "tappix-business-presentation.html");
const previewDir = path.join(dir, "preview");
await fs.mkdir(previewDir, { recursive: true });

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(html).href, { waitUntil: "load" });
  await page.addStyleTag({ content: "#controls { display: none !important; }" });
  for (let i = 1; i <= 8; i++) {
    await page.evaluate((index) => show(index), i - 1);
    await page.screenshot({ path: path.join(previewDir, `slide-${String(i).padStart(2, "0")}.png`) });
    const overflow = await page.evaluate(() => {
      const slide = document.querySelector(".slide.active");
      return [...slide.querySelectorAll("h1,h2,h3,p,.brand,.eyebrow")].filter((node) => {
        const box = node.getBoundingClientRect();
        const slideBox = slide.getBoundingClientRect();
        return box.right > slideBox.right + 1 || box.bottom > slideBox.bottom + 1;
      }).map((node) => node.textContent?.trim().slice(0, 70));
    });
    if (overflow.length) throw new Error(`Slide ${i} has overflow: ${overflow.join("; ")}`);
  }
  await page.pdf({ path: path.join(dir, "tappix-business-presentation.pdf"), printBackground: true, preferCSSPageSize: true });
} finally {
  await browser.close();
}
