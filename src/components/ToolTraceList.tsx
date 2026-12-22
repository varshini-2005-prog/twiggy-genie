'use client';

import { useState } from 'react';
import { ChevronDown, ChevronRight, Wrench, AlertCircle, CheckCircle2 } from 'lucide-react';

export interface ToolTrace {
  toolCallId?: string;
  toolName: string;
  input: unknown;
  outputSummary: string;
  output?: unknown;
  isError?: boolean;
  durationMs: number;
}

export function ToolTraceList({ traces }: { traces: ToolTrace[] }) {
  const [openIdx, setOpenIdx] = useState<number | null>(null);

  if (!traces || traces.length === 0) return null;

  return (
    <div className="mb-2 space-y-1.5">
      {traces.map((trace, idx) => {
        const isOpen = openIdx === idx;
        return (
          <div
            key={`${trace.toolName}-${idx}`}
            className={`rounded-lg border text-xs transition-colors ${
              trace.isError
                ? 'border-red-200 bg-red-50/70 text-red-900'
                : 'border-stone-200 bg-stone-50 text-stone-700'
            }`}
          >
            <button
              type="button"
              onClick={() => setOpenIdx(isOpen ? null : idx)}
              className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left"
            >
              {isOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-60" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-60" />
              )}
              {trace.isError ? (
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-red-600" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
              )}
              <Wrench className="h-3 w-3 shrink-0 opacity-50" />
              <span className="font-mono font-semibold">{trace.toolName}</span>
              <span className="truncate text-stone-500">{trace.outputSummary}</span>
              <span className="ml-auto shrink-0 rounded bg-white/80 px-1.5 py-0.5 font-mono text-[10px] text-stone-500">
                {trace.durationMs}ms
              </span>
            </button>
            {isOpen && (
              <div className="border-t border-stone-200/80 px-3 py-2 font-mono text-[11px] space-y-2 overflow-x-auto">
                <div>
                  <div className="mb-0.5 text-[10px] font-sans font-semibold uppercase tracking-wide text-stone-400">
                    Input
                  </div>
                  <pre className="whitespace-pre-wrap break-all text-stone-700">
                    {JSON.stringify(trace.input, null, 2)}
                  </pre>
                </div>
                {trace.output !== undefined && (
                  <div>
                    <div className="mb-0.5 text-[10px] font-sans font-semibold uppercase tracking-wide text-stone-400">
                      Result
                    </div>
                    <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap break-all text-stone-700">
                      {JSON.stringify(trace.output, null, 2)}
                    </pre>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
