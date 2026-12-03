import { cleanHolderName, holderNameQueue, readHolderNames, ticketHolderName } from '@/lib/tickets/holder-names'

describe('ticket holder names', () => {
  it('sanitises the request and drops malformed lines', () => {
    expect(
      readHolderNames([
        { tierId: 'men', name: '  Amina   Diallo ' },
        { tierId: 'kids', name: '' },
        null,
        'x',
        { tierId: 'kids', name: 'Yusuf\u0000 Diallo' },
      ])
    ).toEqual([
      { tierId: 'men', name: 'Amina Diallo' },
      { tierId: 'kids', name: 'Yusuf Diallo' },
    ])
    expect(readHolderNames('nope')).toEqual([])
    expect(readHolderNames([{ tierId: 'a', name: 'A B' }, { tierId: 'a', name: 'C D' }], 1)).toHaveLength(1)
    expect(cleanHolderName('x'.repeat(200))).toHaveLength(80)
  })

  it('hands each ticket the next name of its own tier, whatever order tickets are created in', () => {
    const take = holderNameQueue([
      { tierId: 'men', name: 'Omar Ali' },
      { tierId: 'kids', name: 'Sara Ali' },
      { tierId: 'men', name: 'Bilal Ali' },
    ])
    expect(take('kids')).toBe('Sara Ali')
    expect(take('men')).toBe('Omar Ali')
    expect(take('men')).toBe('Bilal Ali')
    expect(take('men')).toBe('')
  })

  it('untiered names (single-tier orders) serve any tier', () => {
    const take = holderNameQueue([
      { tierId: '', name: 'Omar Ali' },
      { tierId: '', name: 'Sara Ali' },
    ])
    expect(take('ga')).toBe('Omar Ali')
    expect(take(undefined)).toBe('Sara Ali')
    expect(take('ga')).toBe('')
  })

  it('reads the holder, then a plus-one, then the buyer', () => {
    expect(ticketHolderName({ holder_name: 'Sara Ali', attendee_name: 'Omar Ali' })).toBe('Sara Ali')
    expect(ticketHolderName({ plus_one_name: 'Sara', attendee_name: 'Omar Ali' })).toBe('Sara')
    expect(ticketHolderName({ attendee_name: 'Omar Ali' })).toBe('Omar Ali')
  })
})
