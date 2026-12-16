import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askAiStream } from '../../api/ai.api';
import AI from './AI';

vi.mock('../../utils/withMotion', () => ({ withMotion: () => undefined }));
vi.mock('../../api/ai.api', () => ({
  getAiRepositories: async () => ({ repositories: [] }),
  getAiTelemetry: async () => ({}),
  getChatSessions: async () => ({ sessions: [{ sessionId: '1', title: 'Saved chat' }] }),
  getChatSession: async () => ({ session: { sessionId: '1' } }),
  askAiStream: vi.fn(async () => ({ answer: 'Done' })),
}));

describe('AI composer', () => {
  beforeEach(async () => {
    HTMLElement.prototype.scrollIntoView = vi.fn();
    render(<AI />);
    await screen.findByText('Saved chat');
  });

  afterEach(() => {
    cleanup();
    delete HTMLElement.prototype.scrollIntoView;
    vi.clearAllMocks();
  });

  it('focuses the composer for new chats and loaded sessions', async () => {
    const composer = screen.getByRole('textbox');
    fireEvent.click(screen.getByRole('button', { name: 'New Chat' }));
    expect(document.activeElement).toBe(composer);
    composer.blur();
    fireEvent.click(screen.getByText('Saved chat'));
    await waitFor(() => expect(document.activeElement).toBe(composer));
  });

  it('focuses with Ctrl+K without stealing keys from a field', () => {
    const select = screen.getByRole('combobox');
    select.focus();
    fireEvent.keyDown(select, { key: 'k', ctrlKey: true });
    expect(document.activeElement).toBe(select);
    select.blur();
    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true });
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
  });

  it('reserves Shift+Enter for newlines and sends on Enter', async () => {
    const composer = screen.getByRole('textbox');
    fireEvent.change(composer, { target: { value: 'first\nsecond' } });
    fireEvent.keyDown(composer, { key: 'Enter', shiftKey: true });
    expect(askAiStream).not.toHaveBeenCalled();
    fireEvent.keyDown(composer, { key: 'Enter' });
    await waitFor(() => expect(askAiStream).toHaveBeenCalledTimes(1));
    expect(askAiStream.mock.calls[0][0].message).toBe('first\nsecond');
  });
});
