// IEEE-754 binary16 <-> binary32 compiler-rt helpers for baseline x86_64-pc-windows-msvc.
// Blood's `ui` emits f16 canvas instance conversions that lower to __extendhfsf2 / __truncsfhf2
// when compiling without F16C, and MSVC's CRT does not provide these LLVM builtins.

float __extendhfsf2(_Float16 h) {
    unsigned short bits;
    __builtin_memcpy(&bits, &h, sizeof(bits));
    unsigned int sign = ((unsigned int)(bits & 0x8000u)) << 16;
    unsigned int exp = (bits >> 10) & 0x1fu;
    unsigned int frac = bits & 0x03ffu;
    unsigned int out;
    if (exp == 0u) {
        if (frac == 0u) {
            out = sign;
        } else {
            exp = 1u;
            while ((frac & 0x0400u) == 0u) {
                frac <<= 1;
                exp--;
            }
            frac &= 0x03ffu;
            out = sign | ((exp + 112u) << 23) | (frac << 13);
        }
    } else if (exp == 31u) {
        out = sign | 0x7f800000u | (frac << 13) | (frac ? 0x00400000u : 0u);
    } else {
        out = sign | ((exp + 112u) << 23) | (frac << 13);
    }
    float f;
    __builtin_memcpy(&f, &out, sizeof(f));
    return f;
}

_Float16 __truncsfhf2(float f) {
    unsigned int bits;
    __builtin_memcpy(&bits, &f, sizeof(bits));
    unsigned short sign = (unsigned short)((bits >> 16) & 0x8000u);
    unsigned int exp = (bits >> 23) & 0xffu;
    unsigned int frac = bits & 0x007fffffu;
    unsigned short out;
    if (exp == 255u) {
        out = (frac == 0u) ? (unsigned short)(sign | 0x7c00u)
                           : (unsigned short)(sign | 0x7c00u | ((frac >> 13) | 0x0200u));
    } else if (exp > 142u) {
        out = (unsigned short)(sign | 0x7c00u);
    } else if (exp < 113u) {
        if (exp < 102u) {
            out = sign;
        } else {
            unsigned int sig = frac | 0x00800000u;
            unsigned int shift = 126u - exp;
            unsigned int half_bit = 1u << (shift - 1u);
            unsigned int sticky = (sig & (half_bit - 1u)) != 0u;
            unsigned int rounded = sig >> shift;
            if ((sig & half_bit) && (sticky || (rounded & 1u))) {
                rounded++;
            }
            out = (unsigned short)(sign | rounded);
        }
    } else {
        unsigned int h_exp = exp - 112u;
        unsigned int rounded = (h_exp << 10) | (frac >> 13);
        unsigned int rem = frac & 0x1fffu;
        if (rem > 0x1000u || (rem == 0x1000u && (rounded & 1u))) {
            rounded++;
        }
        out = (unsigned short)(sign | rounded);
    }
    _Float16 h;
    __builtin_memcpy(&h, &out, sizeof(h));
    return h;
}
