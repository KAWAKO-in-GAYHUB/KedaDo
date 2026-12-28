import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { brightness, skins, tokens, type Skin } from "./tokens";
export type Appearance = {
  skin: Skin;
  mode: string;
  material: string;
  applied: boolean;
  supported: boolean;
  accent: string | null;
  platform?: string;
};
export function useAppearance(transparentCanvas = false) {
  const [prefs, set] = useState<Appearance>();
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    let version = 0;
    async function update() {
      const id = ++version;
      const p = await invoke<Appearance>("appearance").catch((): Appearance => ({
        skin: "minimal",
        mode: "light",
        material: "solid",
        accent: null,
        supported: false,
        applied: false,
        platform: "",
      }));
      if (id !== version) return;
      if (!["minimal", "material_you", "soft_journal"].includes(p.skin))
        p.skin = "minimal";
      p.material = p.material || "solid";
      if (!["light", "dark", "system"].includes(p.mode)) p.mode = "light";
      const dark = brightness(p.mode, media.matches);
      const root = document.documentElement;
      root.dataset.skin = p.skin;
      root.dataset.platform = p.platform || "";
      root.dataset.brightness = dark ? "dark" : "light";
      root.dataset.material = p.applied ? p.material : "solid";
      // Keep WebView2's transparent document canvas out of the UA color scheme.
      const controls = transparentCanvas
        ? document.getElementById("root")!
        : root;
      controls.style.colorScheme = dark ? "dark" : "light";
      for (const skin of skins) {
        const colors = tokens(skin, dark, p.accent);
        for (const name of ["bg", "paper", "a", "soft", "anniversary"] as const)
          root.style.setProperty("--" + skin + "-" + name, colors[name]);
        if (skin === p.skin)
          for (const [key, value] of Object.entries(colors))
            root.style.setProperty("--" + key, value);
      }
      set(p);
    }
    const stop = listen("kedado://appearance", update);
    void update();
    media.addEventListener("change", update);
    return () => {
      version++;
      media.removeEventListener("change", update);
      stop.then((fn) => fn());
    };
  }, [transparentCanvas]);
  return prefs;
}
