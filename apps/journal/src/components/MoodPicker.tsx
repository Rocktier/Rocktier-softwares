import { t } from "../i18n";
import MoodIcon from "./MoodIcon";

interface Props {
  selected: string | null;
  onSelect: (mood: string | null) => void;
}

const MOODS = [
  { key: "happy" },
  { key: "neutral" },
  { key: "sad" },
  { key: "angry" },
  { key: "tired" },
  { key: "custom" },
] as const;

export default function MoodPicker({ selected, onSelect }: Props) {
  return (
    <div className="mood-picker">
      {MOODS.map((m) => (
        <button
          key={m.key}
          className={`mood-btn ${selected === m.key ? "active" : ""}`}
          aria-pressed={selected === m.key}
          onClick={() => onSelect(selected === m.key ? null : m.key)}
          title={t("mood." + m.key)}
        >
          <MoodIcon mood={m.key} size={16} />
        </button>
      ))}
    </div>
  );
}
