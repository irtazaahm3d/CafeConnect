'use strict';

const fs = require('node:fs');
const path = require('node:path');

function initialData() {
  return {
    menu: [
      { id: 'M01', name: 'Chicken Paratha Roll', description: 'Grilled chicken, crunchy onion and mint chutney in a flaky paratha.', category: 'Meals', price: 290, available: true },
      { id: 'M02', name: 'Chicken Biryani', description: 'Spiced basmati rice and chicken, served with a side of raita.', category: 'Meals', price: 420, available: true },
      { id: 'M03', name: 'Vegetable Sandwich', description: 'Toasted bread with vegetables, cheese and a green chutney spread.', category: 'Meals', price: 210, available: true },
      { id: 'M04', name: 'Aloo Samosas', description: 'Two crisp pastry pockets with a spiced potato filling.', category: 'Snacks', price: 120, available: true },
      { id: 'M05', name: 'Masala Fries', description: 'Golden fries tossed with tangy masala.', category: 'Snacks', price: 180, available: true },
      { id: 'M06', name: 'Doodh Patti', description: 'Strong milk tea brewed fresh at the counter.', category: 'Drinks', price: 100, available: true },
      { id: 'M07', name: 'Mint Lemonade', description: 'Chilled lemon, fresh mint and a little fizz.', category: 'Drinks', price: 160, available: true }
    ],
    orders: [],
    reports: []
  };
}

class JsonStore {
  constructor(filename) {
    this.filename = filename;
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    try {
      this.data = JSON.parse(fs.readFileSync(filename, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      this.persist(initialData());
    }
  }

  transaction(change) {
    const draft = structuredClone(this.data);
    const result = change(draft);
    this.persist(draft);
    return result;
  }

  persist(data) {
    const pending = this.filename + '.next';
    const handle = fs.openSync(pending, 'w', 0o600);
    try {
      fs.writeFileSync(handle, JSON.stringify(data, null, 2) + '\n');
      fs.fsyncSync(handle);
    } finally {
      fs.closeSync(handle);
    }
    fs.renameSync(pending, this.filename);
    this.data = data;
  }
}

module.exports = { JsonStore };
