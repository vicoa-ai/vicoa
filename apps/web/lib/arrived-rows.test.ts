import { describe, expect, it } from 'vitest';
import { arrivedKeys } from './arrived-rows';

describe('arrivedKeys', () => {
  it('is what follows the last known row', () => {
    expect(arrivedKeys(['a', 'b'], ['a', 'b', 'c', 'd'])).toEqual(['c', 'd']);
  });

  it('leaves out history loaded above and rows opened in the middle', () => {
    expect(arrivedKeys(['c', 'd'], ['a', 'b', 'c', 'd'])).toEqual([]);
    expect(arrivedKeys(['a', 'd'], ['a', 'b', 'c', 'd'])).toEqual([]);
  });

  it('is empty for a first load and for another list', () => {
    expect(arrivedKeys([], ['a', 'b'])).toEqual([]);
    expect(arrivedKeys(['x', 'y'], ['a', 'b'])).toEqual([]);
  });

  it('is empty when a whole batch lands at once', () => {
    expect(arrivedKeys(['a'], ['a', 'b', 'c', 'd', 'e'])).toEqual([]);
  });

  it('still finds the arrival when the row it followed was replaced', () => {
    expect(arrivedKeys(['a', 'sent'], ['a', 'stored', 'reply'])).toEqual(['stored', 'reply']);
  });
});
