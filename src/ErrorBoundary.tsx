import { Component, type ReactNode } from "react";

interface State { error: Error | null; }

export default class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 60, textAlign: "center", color: "#fff" }}>
          <h2 style={{ marginBottom: 12 }}>⚠️ Something went wrong</h2>
          <p style={{ color: "#aaa", marginBottom: 20 }}>{this.state.error.message}</p>
          <button
            className="tool-btn primary"
            onClick={() => { this.setState({ error: null }); window.location.reload(); }}
          >
            Reload Editor
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}