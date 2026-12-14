// Optional recording of the packaged webview in the isolated test profile.
const fs = require('node:fs');
const path = require('node:path');
module.exports = async function tour(frame, dir) {
    fs.mkdirSync(dir, { recursive: true });
    const clip = await frame.locator('body').boundingBox();
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const click = (sel) => frame.locator(sel).evaluate((button) => button.click());
    const stamps = [];
    let active = true;
    const record = async () => {
        while (active) {
            const at = performance.now();
            const file = 'frame-' + String(stamps.length).padStart(4, '0') + '.png';
            await frame.page().screenshot({ clip, scale: 'css', path: path.join(dir, file) });
            stamps.push({ at, file });
            await wait(Math.max(0, 55 - (performance.now() - at)));
        }
    };
    await click('[data-id=search]');
    const work = record();
    try {
        await wait(800);
        await click('#replay');
        await wait(4950);
        await click('[data-id=search]');
        await wait(1150);
        await click('[data-tab=rag]');
        await wait(1750);
        await frame.getByLabel('Document stage').selectOption('0');
        await wait(1300);
        await frame.getByLabel('Document stage').selectOption('1');
        await wait(1600);
        await click('[data-tab=resources]');
        await wait(1900);
        await click('[data-tab=performance]');
        await wait(1800);
        await click('[data-tab=rag]');
        await frame.getByLabel('Document stage').selectOption('2');
        await wait(1000);
    } finally {
        active = false;
        await work;
        const lines = stamps.map(
            ({ at, file }, i) =>
                "file '" + file + "'\nduration " + ((stamps[i + 1]?.at || at + 250) - at) / 1000,
        );
        fs.writeFileSync(path.join(dir, 'frames.txt'), lines.join('\n') + '\n');
    }
};
