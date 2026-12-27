"use client";

import React from "react";
import { Check, Info, TriangleAlert } from "lucide-react";
import type { Notification } from "@/stores/useTradingStore";

const TONES = {
  good: { Icon: Check, color: "text-[#4ECCA3]", border: "border-[#4ECCA3]/40" },
  bad: { Icon: TriangleAlert, color: "text-[var(--fixed-red)]", border: "border-[var(--fixed-red)]/40" },
  info: { Icon: Info, color: "text-[var(--t2)]", border: "border-[var(--border-strong)]" },
};

export const NotificationToast = React.memo<{ notification: Notification | null }>(function NotificationToast({
  notification,
}) {
  if (!notification) return null;
  const { Icon, color, border } = TONES[notification.tone];
  return (
    <div
      role={notification.tone === "bad" ? "alert" : "status"}
      className={`fixed top-16 left-1/2 -translate-x-1/2 z-[70] w-[min(92vw,440px)] bg-[#0f1417] border ${border} shadow-xl px-4 py-3 text-[13px] leading-relaxed flex items-start gap-2.5 text-[var(--t1)]`}
    >
      <Icon className={`h-4 w-4 mt-0.5 shrink-0 ${color}`} />
      <span>{notification.text}</span>
    </div>
  );
});
