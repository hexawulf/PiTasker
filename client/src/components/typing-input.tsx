import { useState, type ComponentProps } from "react";
import { Input } from "@/components/ui/input";

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * An Input for fields whose value comes back normalised from the crontab line
 * (trimmed, single-spaced). It keeps what the operator types — including a
 * space at the end, before the next word — and takes a new value from the
 * parent only when that value really differs (B2 review r6 #1: a controlled
 * input fed from the trimmed line lost every space as it was typed).
 */
export function TypingInput({ value, onValueChange, ...rest }: Omit<ComponentProps<typeof Input>, "value" | "onChange"> & { value: string; onValueChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    // adjust during render: a change from outside (another control, a reload)
    // replaces the text; the echo of what is being typed does not
    setSeen(value);
    if (norm(value) !== norm(text)) setText(value);
  }
  return (
    <Input
      {...rest}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onValueChange(e.target.value);
      }}
    />
  );
}
