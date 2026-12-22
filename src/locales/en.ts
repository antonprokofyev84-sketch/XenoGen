import characters from './en/characters.json';
import combat from './en/combat.json';
import interaction from './en/interaction.json';
import inventory from './en/inventory.json';
import region from './en/region.json';
import world from './en/world.json';

const en = {
  ...interaction,
  ...world,
  ...characters,
  ...inventory,
  ...region,
  ...combat,
};

export default en;
