'use client';

import { Eye, EyeOff } from 'lucide-react';
import { useState } from 'react';
import { Input } from './field';

/** A password field with a button to show what was typed. */
export function PasswordInput(props: Omit<React.ComponentProps<'input'>, 'type'>) {
  const [shown, setShown] = useState(false);
  const Icon = shown ? EyeOff : Eye;

  return (
    <div className="relative">
      <Input {...props} type={shown ? 'text' : 'password'} className="pr-12" />
      <button
        type="button"
        onClick={() => setShown((s) => !s)}
        aria-label={shown ? 'Hide password' : 'Show password'}
        aria-pressed={shown}
        className="text-ink-3 hover:text-ink absolute inset-y-0 right-0 flex w-12 items-center justify-center rounded-r-lg"
      >
        <Icon className="size-5" aria-hidden />
      </button>
    </div>
  );
}
