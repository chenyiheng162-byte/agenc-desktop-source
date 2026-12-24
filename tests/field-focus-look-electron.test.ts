// The chat look draws its focus ring inside a control. In a field whose text begins at the very edge of its input the ring
// lay on the first letter (Hire's search in 0.1.39), so there it goes round the whole field.
import { expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page.js";

type Rings = Record<string, { input: string; field: string; covered: boolean }>;

it("draws the focus ring round the field, never on the first letter", async () => {
  const themes = await measureInLook<Rings>(String.raw`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import './src/renderer/market.css';
    import './src/renderer/src/components/settings-search.css';
    import './src/renderer/src/components/provider-spend.css';
    import './src/renderer/src/look/keyboard.css';
    // The fields as their components draw them, with the classes that style them.
    flushSync(() => createRoot(document.getElementById('root')).render(<>
      <div className="market-workspace">
        <div className="market-search"><svg width="15" height="15" /><input type="search" defaultValue="haiku" /></div>
        <span className="market-dollar"><span aria-hidden="true">$</span><input defaultValue="1.50" /></span>
        <label className="market-field"><input defaultValue="haiku" /></label>
      </div>
      <div className="settings-search"><svg width="15" height="15" /><input type="search" defaultValue="haiku" /></div>
      <div className="plugin-search"><svg width="15" height="15" /><input type="search" defaultValue="haiku" /></div>
      <div className="ws-search"><svg /><input type="search" defaultValue="haiku" /></div>
      <div className="provider-spend-panel"><div className="provider-warning-field"><span>USD</span><input defaultValue="1.50" /></div></div>
    </>));
    const ring = (node) => { const s = getComputedStyle(node); return s.outlineStyle === 'none' ? 'none' : s.outlineWidth + ' ' + s.outlineStyle; };
    window.measure = () => Object.fromEntries([...document.querySelectorAll('input')].map((input) => {
      input.focus();
      const field = input.parentElement, s = getComputedStyle(input);
      return [field.className, { input: ring(input), field: ring(field),
        covered: s.outlineStyle !== 'none' && parseFloat(s.outlineOffset) < 0 && parseFloat(s.paddingLeft) < parseFloat(s.outlineWidth) }];
    }));
  `, undefined, { focused: true });
  for (const [theme, rings] of Object.entries(themes)) {
    expect(Object.values(rings).some((one) => one.covered), theme).toBe(false);
    for (const field of ["market-search", "market-dollar", "settings-search", "plugin-search", "ws-search", "provider-warning-field"])
      expect(rings[field], `${theme}: ${field}`).toEqual({ input: "none", field: "3px solid", covered: false });
    // A field with room inside keeps the ring in its own box.
    expect(rings["market-field"], theme).toEqual({ input: "3px solid", field: "none", covered: false });
  }
}, 60_000);
