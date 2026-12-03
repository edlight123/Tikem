import { displayNameOf } from '@/lib/scan/doorRules'

describe('door list names', () => {
  it('a plus-one ticket shows the guest, not the buyer', () => {
    expect(displayNameOf({ attendee_name: 'Amina Diallo', plus_one_name: 'Yusuf' })).toBe('Yusuf')
  })
  it('a normal ticket still shows the holder', () => {
    expect(displayNameOf({ attendee_name: 'Amina Diallo' })).toBe('Amina Diallo')
    expect(displayNameOf({}, 'Profile Name')).toBe('Profile Name')
  })
})
