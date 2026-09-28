"use client";

import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";

import { IconActionButton } from "@/components/shared/buttons/icon-action-button";

/**
 * Icon-only "copy to clipboard" button on the IconActionButton primitive: the label (tooltip + aria)
 * flips to "Copied" — or "Couldn't copy" when the clipboard is unavailable — for a moment after a click.
 */
export function CopyTextButton({
  text,
  label,
  size = "icon-sm",
}: {
  text: string;
  label: string;
  size?: "icon" | "icon-sm" | "icon-xs";
}) {
  const [state, setState] = useState<"copied" | "failed" | null>(null);

  useEffect(() => {
    if (!state) return;
    const timer = window.setTimeout(() => setState(null), 2000);
    return () => window.clearTimeout(timer);
  }, [state]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
  };

  return (
    <IconActionButton
      icon={state === "copied" ? Check : Copy}
      label={state === "copied" ? "Copied" : state === "failed" ? "Couldn't copy" : label}
      onClick={copy}
      size={size}
      active={state === "copied"}
    />
  );
}
