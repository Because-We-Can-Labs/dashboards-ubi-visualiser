/*
 * Copyright dashboards-ubi-visualiser contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HttpStart } from '../../../src/core/public';
import { JudgeRunResult } from '../common';
import { JudgeModal } from './judge_modal';

const FILTERS = {
  q: 'mag',
  client: '',
  segment: '' as const,
  event: '',
  from: 'now-30d',
  to: 'now',
};
const COUNT = { pairs: 25, queries: 3, searches: 40, no_document: 2 };
const run = (r: Partial<JudgeRunResult>): JudgeRunResult => ({
  judged: 0,
  uncertain: 0,
  failed: 0,
  remaining: 0,
  errors: [],
  items: [],
  ...r,
});

function setup(answers: Array<JudgeRunResult | Promise<JudgeRunResult>>) {
  const post = jest.fn();
  for (const a of answers) post.mockImplementationOnce(() => Promise.resolve(a));
  const http = { get: jest.fn().mockResolvedValue(COUNT), post } as unknown as HttpStart;
  const onClose = jest.fn();
  render(<JudgeModal http={http} filters={FILTERS} onClose={onClose} />);
  const limits = () => post.mock.calls.map(([, o]) => JSON.parse(o.body).limit);
  return { http, post, onClose, limits };
}

describe('JudgeModal', () => {
  it('shows the count for the filters before anything runs', async () => {
    const { http, post } = setup([]);
    await screen.findByText('25');
    expect(http.get).toHaveBeenCalledWith('/api/ubi_visualiser/judge/unjudged', {
      query: { ...FILTERS, id: '' },
    });
    expect(screen.getByText(/2 more are skipped/)).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });

  it('judges the page on screen through its ids, spinning only that button', async () => {
    let finish: (r: JudgeRunResult) => void = () => {};
    const post = jest.fn(
      (_url: string, _o: { body: string }) =>
        new Promise<JudgeRunResult>((resolve) => (finish = resolve))
    );
    const http = {
      get: jest.fn().mockResolvedValue(COUNT),
      post,
    } as unknown as HttpStart;
    render(<JudgeModal http={http} filters={FILTERS} pageIds={['a', 'b']} onClose={jest.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Judge this page 25/ }));
    const spins = (name: RegExp) =>
      screen.getByRole('button', { name }).querySelector('.euiLoadingSpinner') !== null;
    await waitFor(() => expect(spins(/Judge this page/)).toBe(true));
    expect(spins(/Judge all/)).toBe(false);
    finish(run({ judged: 4, remaining: 0 }));
    await screen.findByText(/0 still unjudged on this page/);
    expect(JSON.parse(post.mock.calls[0][1].body).filters.id).toBe('a,b');
  });

  it('judges one search when given its id', async () => {
    const http = {
      get: jest.fn().mockResolvedValue(COUNT),
      post: jest.fn(),
    } as unknown as HttpStart;
    render(<JudgeModal http={http} filters={{ ...FILTERS, id: 'ks-1' }} onClose={jest.fn()} />);
    await screen.findByText(/in this search/);
    expect(http.get).toHaveBeenCalledWith('/api/ubi_visualiser/judge/unjudged', {
      query: { ...FILTERS, id: 'ks-1' },
    });
  });

  it('judges 10 in one request', async () => {
    const { limits } = setup([run({ judged: 10, remaining: 15 })]);
    await screen.findByText('25');
    fireEvent.click(screen.getByText('Judge 10'));
    await screen.findByText(/15 still unjudged/);
    expect(limits()).toEqual([10]);
  });

  it('lists each batch as query, document and judgement', async () => {
    setup([
      run({
        judged: 1,
        remaining: 24,
        items: [
          {
            query: 'zinc',
            document: 'Vegan zinc gummies',
            grade: 3,
            label: 'Exact',
            reason: 'zinc',
          },
        ],
      }),
    ]);
    await screen.findByText('25');
    fireEvent.click(screen.getByText('Judge 10'));
    expect(await screen.findByText('Vegan zinc gummies')).toBeTruthy();
    expect(screen.getByText('Exact')).toBeTruthy();
  });

  it('judges all in batches until none remain', async () => {
    const { limits, onClose } = setup([
      run({ judged: 10, remaining: 15 }),
      run({ judged: 10, remaining: 5 }),
      run({ judged: 5, remaining: 0 }),
    ]);
    await screen.findByText('25');
    fireEvent.click(screen.getByRole('button', { name: /Judge all/ }));
    await screen.findByText(/Judged 25/);
    expect(limits()).toEqual([10, 10, 5]);
    fireEvent.click(screen.getByText('Close'));
    expect(onClose).toHaveBeenCalledWith(true);
  });

  it('stops after a batch with failures instead of paying for them again', async () => {
    const { limits } = setup([
      run({ judged: 6, failed: 4, remaining: 19, errors: ['"mag": bad answer'] }),
      run({ judged: 10, remaining: 9 }),
    ]);
    await screen.findByText('25');
    fireEvent.click(screen.getByRole('button', { name: /Judge all/ }));
    await screen.findByText(/4 failed/);
    expect(screen.getByText('"mag": bad answer')).toBeTruthy();
    expect(limits()).toEqual([10]);
  });

  it('cancel stops after the running batch', async () => {
    let finish: (r: JudgeRunResult) => void = () => {};
    const first = new Promise<JudgeRunResult>((resolve) => (finish = resolve));
    const { limits } = setup([first, run({ judged: 10, remaining: 5 })]);
    await screen.findByText('25');
    fireEvent.click(screen.getByRole('button', { name: /Judge all/ }));
    fireEvent.click(await screen.findByText('Cancel after this batch'));
    finish(run({ judged: 10, remaining: 15 }));
    await screen.findByText(/15 still unjudged/);
    await waitFor(() => expect(screen.getByText('Close')).toBeTruthy());
    expect(limits()).toEqual([10]);
  });
});
