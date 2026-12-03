import type { InputHTMLAttributes } from "react";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange" | "min" | "max" | "step"> & {
  value: string | number | null | undefined;
  onChange?: (event: React.ChangeEvent<HTMLInputElement>) => void;
  min?: number | string;
  max?: number | string;
  step?: number | string;
};

export function numericInputText(value: Props["value"]) {
  return value == null || value === "" || (typeof value === "number" && value === 0) || value === "0" ? "" : String(value);
}

/** Keeps the editing buffer as text; zero is shown as an empty field with a hint. */
export function NumericInput({ value, onChange, min: _min, max: _max, step: _step, onFocus, ...props }: Props) {
  const text = numericInputText(value);
  const validate=(event:React.FormEvent<HTMLInputElement>)=>{
    const input=event.currentTarget,raw=input.value;
    if(!raw.trim()){input.setCustomValidity("");return;}
    const number=Number(raw),min=_min==null?undefined:Number(_min),max=_max==null?undefined:Number(_max),step=_step==null||_step==="any"?undefined:Number(_step);
    let message="";
    if(!Number.isFinite(number))message="Enter a valid number.";
    else if(min!==undefined&&number<min)message=`Enter a value of at least ${min}.`;
    else if(max!==undefined&&number>max)message=`Enter a value no greater than ${max}.`;
    else if(step&&Number.isFinite(step)){const base=min||0;const quotient=(number-base)/step;if(Math.abs(quotient-Math.round(quotient))>1e-8)message=`Use increments of ${step}.`;}
    input.setCustomValidity(message);
  };
  return <input
    {...props}
    type="text"
    inputMode="decimal"
    value={text}
    placeholder={props.placeholder || "0"}
    onChange={(event)=>{validate(event);onChange?.(event);}}
    onBlur={(event)=>{validate(event);props.onBlur?.(event);}}
    onFocus={(event) => { event.currentTarget.select(); onFocus?.(event); }}
    data-min={_min}
    data-max={_max}
    data-step={_step}
  />;
}
