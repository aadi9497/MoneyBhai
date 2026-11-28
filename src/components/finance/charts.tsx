"use client";

import type { Basis } from "@/lib/finance/analytics";
import { money, toDecimalString } from "@/lib/money";
import { fmt, fmtMonth } from "@/lib/format";

/** Axis labels only — figures shown to the user always use exact formatting. */
export function fmtCompact(minor: number, currency: string): string {
  const value = Number(toDecimalString(money(minor, currency)));
  return new Intl.NumberFormat("en-US", { style: "currency", currency, notation: "compact", maximumFractionDigits: 1 }).format(value);
}

interface Series {
  key: string;
  label: string;
  color: string;
  values: number[];
}

const H = 180;
const PAD = { l: 52, r: 8, t: 10, b: 26 };

function scale(values: number[]) {
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const span = max - min || 1;
  return { max, min, y: (v: number) => PAD.t + (H - PAD.t - PAD.b) * (1 - (v - min) / span) };
}

function Legend({ items, draft }: { items: { label: string; color: string; line?: boolean }[]; draft: boolean }) {
  return (
    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-muted">
      {items.map((i) => (
        <span key={i.label} className="inline-flex items-center gap-1.5">
          <span className={i.line ? "h-0.5 w-4" : "size-2.5 rounded-sm"} style={{ background: i.color }} aria-hidden />
          {i.label}
        </span>
      ))}
      {draft && (
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm border border-dashed border-ink-muted bg-surface-muted" aria-hidden /> Draft month (not approved)
        </span>
      )}
    </div>
  );
}

/** Grouped monthly bars (optionally with a line). Draft months are drawn hatched and labelled. */
export function MonthBars({
  months,
  bases,
  series,
  line,
  currency,
  label,
  onSelect,
}: {
  months: string[];
  bases: Basis[];
  series: Series[];
  line?: { label: string; color: string; values: number[] };
  currency: string;
  label: string;
  onSelect?: (month: string, seriesKey: string) => void;
}) {
  const W = Math.max(320, months.length * 56 + PAD.l + PAD.r);
  const s = scale([...series.flatMap((x) => x.values), ...(line?.values ?? [])]);
  const slot = (W - PAD.l - PAD.r) / Math.max(months.length, 1);
  const barW = Math.min(22, (slot * 0.72) / series.length);
  const anyDraft = bases.includes("draft");
  return (
    <figure>
      <div className="overflow-x-auto">
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full min-w-[320px]" role="img" aria-label={label}>
          <defs>
            <pattern id="draft-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="5" height="5" fill="white" fillOpacity="0.55" />
              <line x1="0" y1="0" x2="0" y2="5" stroke="white" strokeWidth="2.5" />
            </pattern>
          </defs>
          {[s.max, (s.max + s.min) / 2, s.min].map((v, i) => (
            <g key={i}>
              <line x1={PAD.l} x2={W - PAD.r} y1={s.y(v)} y2={s.y(v)} stroke="var(--color-line)" />
              <text x={PAD.l - 6} y={s.y(v) + 3.5} textAnchor="end" className="fill-ink-muted text-[10px]">
                {fmtCompact(Math.round(v), currency)}
              </text>
            </g>
          ))}
          <line x1={PAD.l} x2={W - PAD.r} y1={s.y(0)} y2={s.y(0)} stroke="var(--color-ink-faint)" />
          {months.map((m, i) => {
            const cx = PAD.l + i * slot + slot / 2;
            return (
              <g key={m}>
                {series.map((ser, si) => {
                  const v = ser.values[i];
                  const top = s.y(Math.max(v, 0));
                  const h = Math.max(Math.abs(s.y(v) - s.y(0)), 1);
                  const x = cx - (barW * series.length) / 2 + si * barW;
                  return (
                    <g key={ser.key} className={onSelect ? "cursor-pointer" : undefined} onClick={() => onSelect?.(m, ser.key)}>
                      <title>{`${fmtMonth(m, "short")} · ${ser.label}: ${fmt(v, currency)}${bases[i] === "draft" ? " (draft)" : ""}`}</title>
                      <rect x={x} y={top} width={barW - 2} height={h} rx={2} fill={ser.color} />
                      {bases[i] === "draft" && <rect x={x} y={top} width={barW - 2} height={h} rx={2} fill="url(#draft-hatch)" />}
                    </g>
                  );
                })}
                <text x={cx} y={H - 9} textAnchor="middle" className="fill-ink-muted text-[10px]">
                  {fmtMonth(m, "short").replace(" 20", " ’")}
                  {bases[i] === "draft" ? "*" : ""}
                </text>
              </g>
            );
          })}
          {line && (
            <g>
              <polyline
                fill="none"
                stroke={line.color}
                strokeWidth={2}
                points={line.values.map((v, i) => `${PAD.l + i * slot + slot / 2},${s.y(v)}`).join(" ")}
              />
              {line.values.map((v, i) => (
                <circle key={i} cx={PAD.l + i * slot + slot / 2} cy={s.y(v)} r={3} fill={line.color}>
                  <title>{`${fmtMonth(months[i], "short")} · ${line.label}: ${fmt(v, currency)}`}</title>
                </circle>
              ))}
            </g>
          )}
        </svg>
      </div>
      <Legend items={[...series.map((x) => ({ label: x.label, color: x.color })), ...(line ? [{ label: line.label, color: line.color, line: true }] : [])]} draft={anyDraft} />
    </figure>
  );
}
