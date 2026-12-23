import type { AssistantPreset } from '@/types';

const MAX_PRESETS = 8;

interface PresetQuickSwitchProps {
  presets: AssistantPreset[];
  selectedPresetId?: string;
  disabled?: boolean;
  onChange: (id: string | undefined) => void;
}

export default function PresetQuickSwitch({ presets, selectedPresetId, disabled, onChange }: PresetQuickSwitchProps) {
  const visiblePresets = presets.filter((preset) => preset.isVisible !== false).slice(0, MAX_PRESETS);
  if (visiblePresets.length === 0) return null;

  return (
    <div role="group" aria-label="Assistant presets" className="mt-7 flex w-full max-w-xl flex-wrap justify-center gap-2">
      {visiblePresets.map((preset) => {
        const isSelected = preset.id === selectedPresetId;
        return (
          <button
            key={preset.id}
            type="button"
            aria-pressed={isSelected}
            disabled={disabled}
            onClick={() => onChange(isSelected ? undefined : preset.id)}
            title={isSelected ? `${preset.name} (click to clear)` : preset.name}
            className={`max-w-[14rem] truncate rounded-full border px-3.5 py-1.5 text-sm leading-5 transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
              isSelected
                ? 'border-blue-200 bg-blue-50 text-blue-700 enabled:hover:bg-blue-100'
                : 'border-slate-200 bg-white text-slate-600 enabled:hover:border-slate-300 enabled:hover:bg-slate-50 enabled:hover:text-slate-900'
            }`}
          >
            {preset.name}
          </button>
        );
      })}
    </div>
  );
}
