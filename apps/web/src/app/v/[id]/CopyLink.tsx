"use client";
import { useState } from "react";

export default function CopyLink() {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard can be blocked; the address bar still has the link
    }
  }
  return (
    <button type="button" className="link-button" onClick={copy}>
      {copied ? "Link copied" : "Copy link"}
    </button>
  );
}
