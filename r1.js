const t0 = performance.now();
note('ready_ms_since_nav', Math.round(performance.now()));
note('localStorage', Object.keys(localStorage));
await wait(800);
await window.__shot('01_title');
note('title', mtext());
note('hud_on_title', hudText());
// keyboard nav: down to settings
const order = [];
for (let i = 0; i < 5; i++) { order.push(document.activeElement && document.activeElement.innerText); await tap('ArrowDown'); }
note('focus order', order);
// open settings by clicking
note('click settings', click(btnByText('Settings')));
await wait(400);
await window.__shot('02_settings');
note('settings', mtext());
// back with Escape
await tap('Escape'); await wait(300);
note('after esc from settings', mtext().slice(0, 120));
click(btnByText('Controls')); await wait(300);
await window.__shot('03_controls');
note('controls', mtext());
await tap('Escape'); await wait(300);
click(btnByText('Campaign')); await wait(300);
await window.__shot('04_missions');
note('missions', mtext());
return log;
