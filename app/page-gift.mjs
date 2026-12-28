// The page as the giver lends it: how it starts, and the only three things anyone may change on it.
export const BASE={words:'This page is yours',yarn:'cranberry',pattern:'snow'};
export const JOBS=[
  {do:'words',label:'Change the words',field:'words',type:'text',max:24,perDay:5000},
  {do:'yarn',label:'Change the colour',field:'yarn',type:'choice',options:['cranberry','pine','coal','rose','cream','plum','rust','sky'],perDay:5000},
  {do:'pattern',label:'Change the pattern',field:'pattern',type:'choice',options:['trees','hearts','snow','reindeer','cats','plain'],perDay:5000},
];
export const pageGift=(linkHash,giver='Sam')=>({to:'Everyone',giver,site:'page',linkHash,yarn:'cranberry',jobs:JOBS});
