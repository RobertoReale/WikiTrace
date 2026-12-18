// Each view, and each panel outside the views, renders inside its own boundary: an error in one
// shows its message there, with Retry, and leaves the rest of the dashboard working.

import { Component, type ComponentChildren } from 'preact';

interface Props {
  /** What stopped working, as the owner knows it: "Library", "The archive's counts". */
  name: string;
  children: ComponentChildren;
}

interface State {
  error: unknown;
}

export function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  return typeof error === 'string' && error !== '' ? error : 'Unknown error';
}

export class Boundary extends Component<Props, State> {
  override state: State = { error: undefined };

  static override getDerivedStateFromError(error: unknown): Partial<State> {
    // `undefined` would read as "no error"; anything thrown is one.
    return { error: error ?? new Error('Unknown error') };
  }

  override componentDidCatch(error: unknown): void {
    console.error(`${this.props.name} failed`, error);
  }

  override render() {
    if (this.state.error === undefined) return this.props.children;
    return (
      <div class="boundary" role="alert">
        <h3>{this.props.name} stopped working</h3>
        <p class="boundary-message">{messageOf(this.state.error)}</p>
        <p class="muted">The other tabs still work.</p>
        <button type="button" class="btn-secondary" onClick={() => { this.setState({ error: undefined }); }}>
          Retry
        </button>
      </div>
    );
  }
}
