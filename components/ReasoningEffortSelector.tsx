'use client';

import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Brain, Check, ChevronDown } from 'lucide-react';
import { REASONING_EFFORT_OPTIONS } from '@/lib/conversationOptions';
import type { ReasoningEffort } from '@/types';

interface ReasoningEffortSelectorProps {
  value: ReasoningEffort;
  onChange: (value: ReasoningEffort) => void;
}

export default function ReasoningEffortSelector({ value, onChange }: ReasoningEffortSelectorProps) {
  const [isOpen, setIsOpen] = useState(false);
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (!isOpen) return;

    const selectedIndex = REASONING_EFFORT_OPTIONS.findIndex((option) => option.value === value);
    optionRefs.current[selectedIndex]?.focus();

    const handlePointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setIsOpen(false);
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setIsOpen(false);
      triggerRef.current?.focus();
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, value]);

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') {
      setIsOpen(false);
      triggerRef.current?.focus();
      return;
    }

    const index = optionRefs.current.findIndex((option) => option === document.activeElement);
    const count = REASONING_EFFORT_OPTIONS.length;
    const nextIndex = event.key === 'ArrowDown' ? (index + 1) % count
      : event.key === 'ArrowUp' ? (index + count - 1) % count
        : event.key === 'Home' ? 0
          : event.key === 'End' ? count - 1
            : null;
    if (nextIndex === null) return;
    event.preventDefault();
    optionRefs.current[nextIndex]?.focus();
  };

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Reasoning effort: ${value}`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        title="Reasoning effort"
        onClick={() => setIsOpen((open) => !open)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setIsOpen(true);
          }
        }}
        className={`flex h-9 items-center gap-1.5 rounded-full px-2.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/50 ${isOpen ? 'bg-slate-100 text-slate-900' : ''}`}
      >
        <Brain className="h-[18px] w-[18px]" />
        <span className="text-xs font-medium">{value}</span>
        <ChevronDown className={`h-3 w-3 text-slate-400 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
      </button>

      {isOpen && (
        <div
          id={menuId}
          role="menu"
          aria-label="Reasoning effort"
          onKeyDown={handleMenuKeyDown}
          className="absolute bottom-full left-0 z-30 mb-2 w-40 rounded-xl border border-slate-200/80 bg-white p-1.5 shadow-[0_8px_24px_-6px_rgba(15,23,42,0.18)]"
        >
          {REASONING_EFFORT_OPTIONS.map((option, index) => (
            <button
              key={option.value}
              ref={(element) => { optionRefs.current[index] = element; }}
              type="button"
              role="menuitemradio"
              aria-checked={value === option.value}
              tabIndex={-1}
              onClick={() => {
                onChange(option.value);
                setIsOpen(false);
                triggerRef.current?.focus();
              }}
              className={`flex h-9 w-full items-center justify-between rounded-lg px-3 text-xs transition-colors hover:bg-slate-100 focus:bg-slate-100 focus:outline-none ${
                value === option.value ? 'bg-slate-50 font-medium text-slate-900' : 'text-slate-600'
              }`}
            >
              <span>{option.label}</span>
              {value === option.value && <Check className="h-3.5 w-3.5 text-slate-600" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
