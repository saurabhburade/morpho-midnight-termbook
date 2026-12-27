"use client";

import { Volume2, VolumeX } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";
import { SoundProvider, useSound, useSoundSettings } from "@/lib/sound";
import { selectSound } from "@/lib/sounds/select";

const storageKey = "midnight-click-sounds";
const ToggleClickSoundsContext = createContext(() => {});

function ClickFeedback() {
  const play = useSound(selectSound);

  useEffect(() => {
    function onClick(event: MouseEvent) {
      const target = event.target;
      if (!(target instanceof Element) || target.closest(".sound-toggle"))
        return;
      // Arrow-key navigation activates tabs through a synthetic click.
      if (!event.isTrusted && target.getAttribute("role") !== "tab") return;
      // Native labels forward a click to their associated control.
      const label = target.closest("label");
      if (label?.control && !label.control.contains(target)) return;
      play();
    }

    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [play]);

  return null;
}

export function ClickSoundProvider({ children }: { children: ReactNode }) {
  const [enabled, setEnabled] = useState(() => {
    try {
      return localStorage.getItem(storageKey) !== "off";
    } catch {
      return true;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, enabled ? "on" : "off");
    } catch {
      // The setting still applies to the current page.
    }
  }, [enabled]);

  return (
    <ToggleClickSoundsContext.Provider
      value={() => setEnabled((current) => !current)}
    >
      <SoundProvider enabled={enabled}>
        <ClickFeedback />
        {children}
      </SoundProvider>
    </ToggleClickSoundsContext.Provider>
  );
}

export function ClickSoundToggle() {
  const toggle = useContext(ToggleClickSoundsContext);
  const { enabled } = useSoundSettings();
  const Icon = enabled ? Volume2 : VolumeX;

  return (
    <button
      className="sound-toggle icon-button"
      type="button"
      aria-label="Click sounds"
      aria-pressed={enabled}
      title={enabled ? "Mute click sounds" : "Unmute click sounds"}
      onClick={toggle}
    >
      <Icon size={17} aria-hidden="true" />
    </button>
  );
}
