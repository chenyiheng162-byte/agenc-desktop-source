import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  /** What stands here, as the sentence names it: "This job". */
  readonly what: string;
  /** What is drawn. When a newer one comes, it is drawn again. */
  readonly of?: unknown;
  /** A row of a list stays a row. */
  readonly row?: boolean;
  readonly children: ReactNode;
}

/**
 * One part of Market that cannot be drawn says so where it stands, and
 * everything around it stays: the other rows, the other places, the window.
 */
export class MarketBoundary extends Component<Props, { readonly failed: boolean; readonly of: unknown }> {
  state = { failed: false, of: this.props.of };

  static getDerivedStateFromError(): { failed: boolean } { return { failed: true }; }

  static getDerivedStateFromProps(props: Props, state: { readonly of: unknown }): { failed: boolean; of: unknown } | null {
    return props.of === state.of ? null : { failed: false, of: props.of };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[market] could not be drawn", error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    const words = <>
      {this.props.what} could not be shown.{" "}
      <button type="button" className="market-link" onClick={() => this.setState({ failed: false })}>Try again</button>
    </>;
    return this.props.row
      ? <li className="market-job market-need" role="note"><span>{words}</span></li>
      : <p className="market-warn" role="note">{words}</p>;
  }
}
