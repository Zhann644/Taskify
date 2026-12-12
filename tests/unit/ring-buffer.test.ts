import { describe, expect, it } from 'vitest';
import { RingBuffer } from '../../src/server/ring-buffer';

describe('RingBuffer', () => {
  it('keeps only the last maxBytes', () => {
    const buffer = new RingBuffer(4);
    buffer.push('abc');
    buffer.push('def');
    expect(buffer.size).toBe(4);
    expect(buffer.toBuffer().toString()).toBe('cdef');
  });

  it('returns the requested tail', () => {
    const buffer = new RingBuffer(100);
    buffer.push('hello ');
    buffer.push('world');
    expect(buffer.toBuffer(5).toString()).toBe('world');
    expect(buffer.toBuffer(0).toString()).toBe('');
    expect(buffer.toBuffer(1000).toString()).toBe('hello world');
  });

  it('accepts buffers and trims across chunk boundaries', () => {
    const buffer = new RingBuffer(3);
    buffer.push(Buffer.from('ab'));
    buffer.push(Buffer.from('cd'));
    expect(buffer.size).toBe(3);
    expect(buffer.toBuffer().toString()).toBe('bcd');
  });

  it('clears content', () => {
    const buffer = new RingBuffer(10);
    buffer.push('abc');
    buffer.clear();
    expect(buffer.size).toBe(0);
    expect(buffer.toBuffer()).toHaveLength(0);
  });
});
