import { Component } from "react";

export default class ErrorBoundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;

    return (
      <main role="alert" style={{ padding: "2rem", textAlign: "center" }}>
        <h1>We couldn’t display this page</h1>
        <p>Try again or reload the page to start over.</p>
        <button type="button" onClick={() => this.setState({ failed: false })}>
          Try again
        </button>{" "}
        <button type="button" onClick={() => window.location.reload()}>
          Reload page
        </button>
      </main>
    );
  }
}
