import * as Select from "@radix-ui/react-select"
import { Check, ChevronDown, ChevronUp } from "lucide-react"

export function WorkSelect({ label, id, value, options, placeholder, disabled, container, onChange }: {
  label: string
  id?: string
  value: string
  options: { value: string; label: string }[]
  placeholder?: string
  disabled?: boolean
  container?: HTMLElement | null
  onChange: (value: string) => void
}) {
  return <Select.Root value={options.some(option => option.value === value) ? "option:" + value : ""}
    disabled={disabled} onValueChange={next => onChange(next.slice("option:".length))}>
    <Select.Trigger id={id} aria-label={label} className="work-select">
      <Select.Value placeholder={placeholder} />
      <Select.Icon asChild><ChevronDown size={15} aria-hidden /></Select.Icon>
    </Select.Trigger>
    <Select.Portal container={container}>
      <Select.Content className="work-select-menu" position="popper" sideOffset={6} collisionPadding={12}>
        <Select.ScrollUpButton className="work-select-scroll"><ChevronUp size={14} /></Select.ScrollUpButton>
        <Select.Viewport className="p-1.5">
          {options.map(option => <Select.Item key={option.value} value={"option:" + option.value} className="work-select-option">
            <Select.ItemText>{option.label}</Select.ItemText>
            <Select.ItemIndicator><Check size={15} aria-hidden /></Select.ItemIndicator>
          </Select.Item>)}
        </Select.Viewport>
        <Select.ScrollDownButton className="work-select-scroll"><ChevronDown size={14} /></Select.ScrollDownButton>
      </Select.Content>
    </Select.Portal>
  </Select.Root>
}
