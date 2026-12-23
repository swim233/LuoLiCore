import { unbreakable } from '../model/memory-sharing-rules';

/** 一段话里的日期、数字带单位不拆到两行（样式 styles/memory-sharing.css 的 .ms-nw） */
export function Unbroken({ text }: { text: string }) {
  return (
    <>
      {unbreakable(text).map((p, i) =>
        p.nowrap ? (
          <span key={i} className="ms-nw">
            {p.text}
          </span>
        ) : (
          p.text
        ),
      )}
    </>
  );
}

/** 名字尽量整个待在一行里；比一行还长时照常在里面折 */
export function KeptNames({ text, names }: { text: string; names: string[] }) {
  const found = names.filter(Boolean).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!found.length) return text;
  return text.split(new RegExp(`(${found.join('|')})`)).map((part, i) =>
    i % 2 ? (
      <span key={i} className="ms-keep">
        {part}
      </span>
    ) : (
      part
    ),
  );
}
