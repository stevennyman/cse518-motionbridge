/* Small, local QR encoder for MotionBridge pairing links (QR Model 2, ECC L). */
(() => {
  function multiply(x, y) {
    let z = 0;
    for (let i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11D);
      z ^= ((y >>> i) & 1) * x;
    }
    return z;
  }

  function divisor(degree) {
    const result = Array(degree).fill(0);
    result[degree - 1] = 1;
    let root = 1;
    for (let i = 0; i < degree; i++) {
      for (let j = 0; j < degree; j++) {
        result[j] = multiply(result[j], root);
        if (j + 1 < degree) result[j] ^= result[j + 1];
      }
      root = multiply(root, 2);
    }
    return result;
  }

  function remainder(data, generator) {
    const result = Array(generator.length).fill(0);
    for (const byte of data) {
      const factor = byte ^ result.shift();
      result.push(0);
      for (let i = 0; i < result.length; i++) result[i] ^= multiply(generator[i], factor);
    }
    return result;
  }

  function appendBits(value, count, output) {
    for (let i = count - 1; i >= 0; i--) output.push((value >>> i) & 1);
  }

  function makeQr(text) {
    const bytes = [...new TextEncoder().encode(text)];
    // Version 4-L holds 78 bytes; Version 5-L holds 106 bytes.
    const version = bytes.length <= 78 ? 4 : 5;
    const dataCount = version === 4 ? 80 : 108;
    const eccCount = version === 4 ? 20 : 26;
    if (bytes.length > (version === 4 ? 78 : 106)) throw new Error('Pairing link is too long for a QR code.');

    const bits = [];
    appendBits(0b0100, 4, bits);
    appendBits(bytes.length, 8, bits);
    for (const byte of bytes) appendBits(byte, 8, bits);
    const capacity = dataCount * 8;
    appendBits(0, Math.min(4, capacity - bits.length), bits);
    while (bits.length % 8) bits.push(0);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) {
      let value = 0;
      for (let j = 0; j < 8; j++) value = (value << 1) | bits[i + j];
      data.push(value);
    }
    for (let pad = 0xEC; data.length < dataCount; pad ^= 0xEC ^ 0x11) data.push(pad);
    const words = data.concat(remainder(data, divisor(eccCount)));

    const size = version * 4 + 17;
    const modules = Array.from({ length: size }, () => Array(size).fill(false));
    const fixed = Array.from({ length: size }, () => Array(size).fill(false));
    function setFixed(x, y, dark) {
      if (x >= 0 && x < size && y >= 0 && y < size) {
        modules[y][x] = dark;
        fixed[y][x] = true;
      }
    }
    function finder(cx, cy) {
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        setFixed(cx + dx, cy + dy, distance !== 2 && distance !== 4);
      }
    }

    for (let i = 0; i < size; i++) {
      setFixed(6, i, i % 2 === 0);
      setFixed(i, 6, i % 2 === 0);
    }
    finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
    const align = version === 4 ? 26 : 30;
    for (const [x, y] of [[align, align]]) {
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        setFixed(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }

    // Format bits: low error correction, mask pattern 0.
    const formatData = 0b01000;
    let rem = formatData;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const format = ((formatData << 10) | rem) ^ 0x5412;
    const bit = (i) => ((format >>> i) & 1) !== 0;
    for (let i = 0; i <= 5; i++) setFixed(8, i, bit(i));
    setFixed(8, 7, bit(6)); setFixed(8, 8, bit(7)); setFixed(7, 8, bit(8));
    for (let i = 9; i < 15; i++) setFixed(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) setFixed(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) setFixed(8, size - 15 + i, bit(i));
    setFixed(8, size - 8, true);

    let bitIndex = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? size - 1 - vert : vert;
          if (fixed[y][x]) continue;
          let dark = bitIndex < words.length * 8 && ((words[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1) !== 0;
          bitIndex++;
          if ((x + y) % 2 === 0) dark = !dark;
          modules[y][x] = dark;
        }
      }
    }

    const path = [];
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      if (modules[y][x]) path.push(`M${x},${y}h1v1h-1z`);
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -4 ${size + 8} ${size + 8}" role="img" aria-label="Scan to pair your phone"><rect x="-4" y="-4" width="${size + 8}" height="${size + 8}" fill="#fff"/><path d="${path.join('')}" fill="#10251f" shape-rendering="crispEdges"/></svg>`;
  }

  window.MotionBridgeQr = { makeQr };
})();
