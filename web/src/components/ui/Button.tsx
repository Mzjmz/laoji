import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

/** shadcn Button，已改为只用 token：圆角胶囊、字号 14/16、token 色与浮雕阴影。 */
export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 rounded-pill font-ui transition-colors focus-visible:outline-none focus-visible:shadow-ring-focus disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        primary: 'bg-primary text-primary-fg shadow-emboss-primary',
        secondary: 'bg-card text-ink shadow-emboss-raised',
        ghost: 'bg-transparent text-fg-2 hover:bg-muted',
      },
      size: { sm: 'h-8 px-4 text-xs', md: 'h-10 px-6 text-sm', lg: 'h-12 px-8 text-base' },
    },
    defaultVariants: { variant: 'primary', size: 'md' },
  },
);
export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}
export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';
    return (
      <Comp ref={ref} className={cn(buttonVariants({ variant, size }), className)} {...props} />
    );
  },
);
Button.displayName = 'Button';
