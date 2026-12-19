import { paymentUrl } from './card-links.service';

describe('paymentUrl', () => {
  it('is the hub web page of the token, with ?lang=en only for English', () => {
    expect(paymentUrl('http://192.168.1.199:4211/', 'tok_abc-123', 'sr')).toBe('http://192.168.1.199:4211/placanje/tok_abc-123');
    expect(paymentUrl('https://book.example.com', 'tok_abc-123', 'en')).toBe('https://book.example.com/placanje/tok_abc-123?lang=en');
  });
});
