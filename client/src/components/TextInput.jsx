import { forwardRef } from 'react';
import { INPUT_CLASS } from '../utils/ui.js';

/** Themed text/date/time/password input using {@link INPUT_CLASS}. */
const TextInput = forwardRef(function TextInput({ className = '', ...props }, ref) {
  return <input ref={ref} className={`${INPUT_CLASS} ${className}`.trim()} {...props} />;
});

export default TextInput;
