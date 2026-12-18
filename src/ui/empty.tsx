// What a view shows when it has nothing to show: what is missing and what to do next.

import type { ComponentChildren } from 'preact';

interface Props {
  title: string;
  children: ComponentChildren;
  /** The next step, as a link to another tab or a button. */
  action?: ComponentChildren;
}

export function EmptyState({ title, children, action }: Props) {
  return (
    <div class="empty">
      <h3>{title}</h3>
      <div class="empty-body">{children}</div>
      {action !== undefined && <div class="empty-action">{action}</div>}
    </div>
  );
}
