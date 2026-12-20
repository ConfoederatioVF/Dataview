import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@framework/utils/utils.ts';

export let badgeVariants = cva(
  'inline-flex items-center rounded-none border px-2 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-sky-500/20 text-sky-500 border-sky-500/30',
        secondary: 'border-border bg-secondary text-secondary-foreground',
        destructive: 'border-transparent bg-primary/20 text-primary border-primary/30',
        outline: 'text-foreground border-border',
        emerald: 'border-transparent bg-[var(--toggled-on-colour)]/20 text-[var(--toggled-on-colour)] border-[var(--toggled-on-colour)]/30',
        amber: 'border-transparent bg-amber-500/20 text-amber-500 border-amber-500/30',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

/**
 * Renders a small badge tag with semantic colour styles.
 *
 * @param {BadgeProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export function Badge (arg0_props: BadgeProps) {
  //Convert from parameters
  let { className, variant, ...props } = arg0_props;

  //Return statement
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}
