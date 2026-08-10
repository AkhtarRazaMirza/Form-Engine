"use client";

import * as React from "react";
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { format, parseISO } from "date-fns";

import { cn } from "~/lib/utils";

export interface DailyCount {
  date: string;
  count: number;
}

/**
 * Fourteen real days of submission counts. When the account has never received
 * a response the chart is suppressed entirely rather than drawn as a flat line
 * pretending to be data.
 */
export function ActivityChart({ data }: { data: DailyCount[] }) {
  const total = data.reduce((sum, day) => sum + day.count, 0);
  const peak = Math.max(...data.map((day) => day.count), 1);

  if (total === 0) {
    return (
      <div className="flex h-[140px] items-center justify-center">
        <p className="mono-label text-ink-4">No responses in the last 14 days</p>
      </div>
    );
  }

  return (
    <div className="h-[140px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: 4 }}>
          <defs>
            <linearGradient id="activity-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--brand)" stopOpacity={0.28} />
              <stop offset="100%" stopColor="var(--brand)" stopOpacity={0} />
            </linearGradient>
          </defs>

          <XAxis
            dataKey="date"
            tickLine={false}
            axisLine={false}
            interval="preserveStartEnd"
            minTickGap={28}
            tick={{ fill: "var(--text-4)", fontSize: 10, fontFamily: "var(--font-geist-mono)" }}
            tickFormatter={(value: string) => format(parseISO(value), "d MMM")}
          />
          <YAxis hide domain={[0, peak * 1.25]} />

          <Tooltip
            cursor={{ stroke: "var(--line-strong)", strokeWidth: 1 }}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const point = payload[0]!.payload as DailyCount;
              return (
                <div className="rounded-md border border-hairline-strong bg-overlay px-2.5 py-1.5 shadow-drop">
                  <p className="mono-label text-ink-4">
                    {format(parseISO(point.date), "d MMM yyyy")}
                  </p>
                  <p className="mt-0.5 font-mono text-sm text-ink numeric">
                    {point.count} {point.count === 1 ? "response" : "responses"}
                  </p>
                </div>
              );
            }}
          />

          <Area
            type="monotone"
            dataKey="count"
            stroke="var(--brand)"
            strokeWidth={1.5}
            fill="url(#activity-fill)"
            dot={false}
            activeDot={{ r: 3, fill: "var(--brand)", stroke: "var(--surface-base)", strokeWidth: 2 }}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function MetricTile({
  label,
  value,
  delta,
  hint,
  className,
}: {
  label: string;
  value: number | string;
  /** Real period-over-period change. Omitted when there is no basis to compare. */
  delta?: { value: number; label: string } | null;
  hint?: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col justify-between gap-3 border-hairline p-4",
        className,
      )}
    >
      <span className="mono-label text-ink-4">{label}</span>
      <div>
        <span className="display numeric block text-[30px] leading-none text-ink">{value}</span>
        {delta ? (
          <span
            className={cn(
              "mono-label mt-2 inline-flex items-center gap-1",
              delta.value > 0 ? "text-brand" : delta.value < 0 ? "text-ink-3" : "text-ink-4",
            )}
          >
            {delta.value > 0 ? "▲" : delta.value < 0 ? "▼" : "—"}
            {Math.abs(delta.value)} {delta.label}
          </span>
        ) : hint ? (
          <span className="mono-label mt-2 block text-ink-4">{hint}</span>
        ) : null}
      </div>
    </div>
  );
}
