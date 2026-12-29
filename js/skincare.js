// Local sample stock only. Source aggregates and summaries stay separate from buyer feedback.
const skincareSamples = ['localhost','127.0.0.1'].includes(location.hostname) ? [
  {
    "product": {
      "id": "sc-aqueria-g90yzs",
      "slug": "aqueria-vitamin-c-face-wash-200ml",
      "name": "Aqueria Vitamin C De-Tan Face Wash · 200 ml",
      "price": 260,
      "original_price": 699,
      "description": "A gel face wash with vitamin C, lactic acid and niacinamide. The 200 ml pump bottle dispenses cleanser directly into your hands.",
      "specs": {
        "Brand": "Aqueria",
        "Volume": "200 ml",
        "Format": "Gel face wash",
        "Key ingredients": "Vitamin C, lactic acid and niacinamide",
        "Pack size": "1 bottle",
        "Country of origin": "India"
      },
      "category": "Skin Care",
      "flags": {
        "latest": true
      },
      "stock": 5,
      "active": true,
      "features": [
        "200 ml",
        "Gel face wash",
        "Vitamin C, lactic acid and niacinamide",
        "1 bottle"
      ],
      "images": [
        "assets/skincare/aqueria-1.webp",
        "assets/skincare/aqueria-2.webp",
        "assets/skincare/aqueria-3.webp",
        "assets/skincare/aqueria-4.webp"
      ]
    },
    "feedback": {
      "source": "https://www.meesho.com/aqueria-de-tan-brightening-vitamin-c-face-wash-with-lactic-acid-niacinamide-deep-cleansing-face-cleanser-for-tan-removal-pigmentation-dark-spots-dull-uneven-skin-tone-brightens-skin-gently-exfoliates-non-drying-formula-for-all-skin-types-200ml-men-women-gentle-cleanser/p/g90yzs",
      "average": 4.2,
      "reviews": 714,
      "distribution": [
        963,
        340,
        159,
        37,
        147
      ],
      "entries": [
        [
          "Parmar Pradeep",
          5,
          "2026-07-28",
          "Liked the fragrance and felt their skin looked brighter."
        ],
        [
          "Mo Haroon",
          5,
          "2026-12-20",
          "Enjoyed the scent and was pleased with the results after trying the cleanser."
        ]
      ]
    }
  },
  {
    "product": {
      "id": "sc-luvyh-7671o2",
      "slug": "luvyh-sunscreen-spf-50-100ml",
      "name": "Luvyh Vitamin C Sunscreen Lotion SPF 50 · 100 ml",
      "price": 250,
      "original_price": 550,
      "description": "A 100 ml bottle of vitamin C sunscreen lotion. The SPF 50 version is shown in the product photos.",
      "specs": {
        "Brand": "Luvyh",
        "Volume": "100 ml",
        "Format": "Sunscreen lotion",
        "Sun protection": "SPF 50",
        "Pack size": "1 bottle",
        "Country of origin": "India"
      },
      "category": "Skin Care",
      "flags": {
        "latest": true
      },
      "stock": 5,
      "active": true,
      "features": [
        "100 ml",
        "Sunscreen lotion",
        "SPF 50",
        "1 bottle"
      ],
      "images": [
        "assets/skincare/luvyh-1.webp",
        "assets/skincare/luvyh-2.webp",
        "assets/skincare/luvyh-3.webp",
        "assets/skincare/luvyh-4.webp"
      ]
    },
    "feedback": {
      "source": "https://www.meesho.com/luvyh-sunscreen-fairness-lotion-spf-40-pa-non-greasy-with-broad-spectrum-uva-uvb-rays-protection-tan-free-skin-all-skin-types-100ml/p/7671o2",
      "average": 4.3,
      "reviews": 31,
      "distribution": [
        37,
        20,
        4,
        3,
        3
      ],
      "entries": [
        [
          "Md md Sarwar",
          5,
          "2024-10-23",
          "Reported repeatedly receiving SPF 50 when they wanted SPF 40."
        ],
        [
          "Puja Jadhav",
          4,
          "2025-01-15",
          "Was satisfied with the replacement after an exchange."
        ]
      ]
    }
  },
  {
    "product": {
      "id": "sc-glamveda-703ins",
      "slug": "glamveda-hybrid-sunscreen-spf-50-pack-of-2",
      "name": "Glamveda Hybrid Sunscreen Lotion SPF 50 PA+++ · Pack of 2",
      "price": 280,
      "original_price": 699,
      "description": "Two tubes of lightweight sunscreen lotion. The listing describes a non-sticky finish and broad-spectrum UVA and UVB coverage.",
      "specs": {
        "Brand": "Glamveda",
        "Listed weight": "120 g",
        "Format": "Hybrid sunscreen lotion",
        "Sun protection": "SPF 50 PA+++",
        "Pack size": "2 tubes",
        "Country of origin": "India"
      },
      "category": "Skin Care",
      "flags": {
        "latest": true
      },
      "stock": 5,
      "active": true,
      "features": [
        "120 g",
        "Hybrid sunscreen lotion",
        "SPF 50 PA+++",
        "2 tubes"
      ],
      "images": [
        "assets/skincare/glamveda-1.webp",
        "assets/skincare/glamveda-2.webp",
        "assets/skincare/glamveda-3.webp",
        "assets/skincare/glamveda-4.webp"
      ]
    },
    "feedback": {
      "source": "https://www.meesho.com/glamveda-hybrid-sunscreen-lotion-spf-50-pa-pack-of-2-broad-spectrum-uvauvb-protection-moisturizing-lightweight-formula-no-white-cast-non-sticky-daily-sun-protection-for-all-skin-types-120g/p/703ins",
      "average": 3.9,
      "reviews": 237,
      "distribution": [
        242,
        174,
        85,
        19,
        74
      ],
      "entries": [
        [
          "Marketplace user",
          4,
          "2024-10-29",
          "Liked the price and scent. Reported that the lotion absorbed well without feeling greasy or leaving a white cast."
        ],
        [
          "Ramneek Kaur",
          5,
          "2026-05-12",
          "Confirmed delivery of the sunscreen that morning."
        ]
      ]
    }
  },
  {
    "product": {
      "id": "sc-ronzille-9nb385",
      "slug": "ronzille-daily-uv-defender-spf-50-set-of-2",
      "name": "Ronzille Daily UV Defender SPF 50 PA+++ · Set of 2",
      "price": 270,
      "original_price": 699,
      "description": "A two-tube set of Ronzille Daily UV Defender sunscreen with vitamin E in a lightweight crème-gel texture.",
      "specs": {
        "Brand": "Ronzille",
        "Pack size": "2 tubes",
        "Listed volume": "60 ml",
        "Format": "Crème gel",
        "Sun protection": "SPF 50 PA+++",
        "Country of origin": "India"
      },
      "category": "Skin Care",
      "flags": {
        "latest": true
      },
      "stock": 5,
      "active": true,
      "features": [
        "Set of 2 tubes",
        "Crème gel with vitamin E",
        "SPF 50 PA+++"
      ],
      "images": [
        "assets/skincare/ronzille-1.webp",
        "assets/skincare/ronzille-2.webp",
        "assets/skincare/ronzille-3.webp",
        "assets/skincare/ronzille-4.webp"
      ]
    },
    "feedback": {
      "source": "https://www.meesho.com/ronzille-sunscreen-spf-50-pa-creme-gel-sun-daily-uv-defender-aquagel-bright-with-vitamin-e-60-ml-set-of-2/p/9nb385",
      "average": 3.8,
      "reviews": 197,
      "distribution": [
        249,
        118,
        74,
        29,
        84
      ],
      "entries": [
        [
          "Marketplace user",
          5,
          "2025-10-13",
          "Liked the product’s appearance and expressed thanks."
        ],
        [
          "Marketplace user",
          5,
          "2026-04-11",
          "Reported receiving an expired product, requested a refund and raised concerns about skin safety."
        ]
      ]
    }
  },
  {
    "product": {
      "id": "sc-kurti-hjqqmz",
      "slug": "womens-floral-short-kurti-combo-pack-of-4",
      "name": "Women’s Floral Cotton Short Kurtis · Pack of 4",
      "price": 620,
      "original_price": 1399,
      "description": "Four stitched cotton kurtis for everyday wear. Each has a round neckline, three-quarter sleeves and an above-knee A-line cut.",
      "specs": {
        "Fabric": "Cotton",
        "Pack size": "4 kurtis",
        "Pattern": "Floral print",
        "Sleeves": "Three-quarter",
        "Neckline": "Round",
        "Length": "Above knee",
        "Fit": "A-line",
        "Construction": "Stitched",
        "Country of origin": "India"
      },
      "category": "Kurtis",
      "flags": {
        "latest": true
      },
      "stock": 5,
      "active": true,
      "features": [
        "Set of four",
        "Floral cotton",
        "Three-quarter sleeves",
        "Round neck"
      ],
      "images": [
        "assets/kurti/floral-1.png", "assets/kurti/floral-2.png",
        "assets/kurti/floral-3.png", "assets/kurti/floral-4.png"
      ]
    },
    "feedback": {
      "source": "https://www.meesho.com/kurti-combo-for-women-short-kurti-for-women-top-for-girls-combo-pack-of-4/p/hjqqmz",
      "average": 4.2,
      "reviews": 641,
      "distribution": [
        1071,
        510,
        205,
        56,
        96
      ],
      "entries": [
        [
          "Asha Vishwakarma",
          5,
          "2026-09-19",
          "Praised the quality of the fabric."
        ],
        [
          "Marketplace user",
          5,
          "2026-09-09",
          "Liked the set overall but was less impressed with the black kurti."
        ]
      ]
    }
  },
  {
    "product": {
      "id": "sc-kurti-i93bq4",
      "slug": "womens-stylish-short-kurtis-pack-of-4",
      "name": "Women’s Stylish Short Kurtis · Pack of 4",
      "price": 620,
      "original_price": 1399,
      "description": "A set of four short kurtis for women.",
      "specs": {
        "Style": "Short kurti",
        "Pack size": "4 kurtis"
      },
      "category": "Kurtis",
      "flags": {
        "latest": true
      },
      "stock": 5,
      "sizes": ["S","M","L","XL","XXL"],
      "active": true,
      "features": [
        "Short length",
        "Set of four"
      ],
      "images": [
        "assets/kurti/stylish-1.png", "assets/kurti/stylish-2.png",
        "assets/kurti/stylish-3.png", "assets/kurti/stylish-4.png"
      ]
    },
    "source": "https://www.meesho.com/pack-of-4-short-kurtis-for-women-stylish-kurtis/p/i93bq4"
  },
  {
    "product": {
      "id": "sc-kurti-iyxlao",
      "slug": "womens-square-neck-short-kurtis-pack-of-3",
      "name": "Women’s Square-Neck Short Kurtis · Pack of 3",
      "price": 650,
      "original_price": 1499,
      "description": "Three printed short kurtis in navy blue, maroon and black, each with a square neckline, long sleeves and side slits.",
      "specs": {
        "Style": "Short kurti",
        "Pack size": "3 kurtis",
        "Neckline": "Square",
        "Colours": "Navy blue, maroon and black"
      },
      "category": "Kurtis",
      "flags": {
        "latest": true
      },
      "stock": 5,
      "active": true,
      "sizes": [
        "XS",
        "S",
        "M",
        "L",
        "XL"
      ],
      "features": [
        "Square neck",
        "Long sleeves",
        "Side slits"
      ],
      "images": [
        "assets/kurti/trio-1.png",
        "assets/kurti/trio-2.png",
        "assets/kurti/trio-3.png",
        "assets/kurti/trio-4.png"
      ]
    },
    "source": "https://www.meesho.com/short-kurti-combo-of-3woman-short-kurti-pack-of-3college-short-kurtinew-short-kurti-topgirls-topkurti/p/iyxlao"
  },
  {
    "product": {
      "id": "sc-kurti-i8j83g",
      "slug": "womens-mixed-print-short-kurtis-pack-of-4",
      "name": "Women’s Mixed Print Short Kurtis · Pack of 4",
      "price": 620,
      "original_price": 1399,
      "description": "Two pink floral prints, a light grey motif print and a striped pink kurti make up this four-piece set.",
      "specs": {
        "Style": "Short kurti",
        "Pack size": "4 kurtis",
        "Sleeves": "Three-quarter length"
      },
      "category": "Kurtis",
      "flags": {
        "latest": true
      },
      "stock": 5,
      "active": true,
      "sizes": [
        "S",
        "M",
        "L",
        "XL",
        "XXL"
      ],
      "features": [
        "Mixed prints",
        "Three-quarter sleeves",
        "Short length"
      ],
      "images": [
        "assets/kurti/mixed-1.png",
        "assets/kurti/mixed-2.png",
        "assets/kurti/mixed-3.png",
        "assets/kurti/mixed-4.png"
      ]
    },
    "source": "https://www.meesho.com/pack-of-4-stylish-short-kurtis-for-women/p/i8j83g"
  },
  {
    "product": {
      "id": "sc-shirt-hk3dx5",
      "slug": "womens-brown-long-sleeve-shirt",
      "name": "Women’s Brown Long-Sleeve Shirt",
      "price": 399,
      "original_price": 999,
      "description": "A solid brown shirt with a pointed collar, full-length sleeves and a curved hem. Wear it tucked in or loose over wide-leg trousers.",
      "specs": {
        "Colour": "Brown",
        "Pattern": "Solid",
        "Sleeves": "Full length",
        "Closure": "Button front"
      },
      "category": "Shirts",
      "flags": {
        "latest": true
      },
      "stock": 5,
      "active": true,
      "sizes": [
        "S",
        "M",
        "L",
        "XL",
        "XXL"
      ],
      "features": [
        "Pointed collar",
        "Button front",
        "Curved hem"
      ],
      "images": [
        "assets/brown-shirt/1.png",
        "assets/brown-shirt/2.png",
        "assets/brown-shirt/3.png"
      ]
    },
    "source": "https://www.meesho.com/s/p/hk3dx5"
  }
] : [];

function seedSkincare() {
  if (!skincareSamples.length) return;
  const list=load(KEYS.products,[]);
  // Preserve earlier local edits and deletions when adding new samples.
  const imported=localStorage.getItem('sc_skincare_preview_v1')
    ? ['sc-aqueria-g90yzs','sc-luvyh-7671o2','sc-glamveda-703ins'] : [];
  const pending=skincareSamples.filter(({product})=>
    !imported.includes(product.id) &&
    !localStorage.getItem('sc_sample_added_'+product.id));
  const floral=list.find(item=>item.id==='sc-kurti-hjqqmz');
  const updatePrice=floral && Number(floral.price)===599 && !localStorage.getItem('sc_kurti_price_v2');
  if (updatePrice) floral.price=620;
  const stylish=list.find(p=>p.id==='sc-kurti-i93bq4');
  const sizesPending=stylish && !stylish.sizes && !localStorage.getItem('sc_kurti_sizes_v1');
  if (sizesPending) {
    stylish.sizes=['S','M','L','XL','XXL'];
    if(stylish.stock===0) stylish.stock=5;
  }
  let updatedImage=false;
  const tee=list.find(p=>p.slug==='damn-gud-branded-mens-stripes-half-sleeve-tshirt');
  const updateTee=tee && !localStorage.getItem('sc_damn_gud_gallery_v1');
  if (updateTee) {
    tee.images=[1,2,3,4].map(n=>'assets/damn-gud/'+n+'.png');
    updatedImage=true;
  }
  for (const item of [floral,stylish]) {
    const pending=src=>src==='assets/kurti/photo-pending.svg' || src==='assets/kurti/floral-mockup.png' || src==='assets/kurti/stylish-mockup.png';
    if (!item?.images?.some(pending)) continue;
    const sample=skincareSamples.find(row=>row.product.id===item.id);
    item.images=[...new Set(item.images.flatMap(src=>pending(src) ? sample.product.images : [src]))];
    updatedImage=true;
  }
  if (!pending.length && !updatePrice && !sizesPending && !updatedImage) return;
  for (const {product} of pending) {
    if (!list.some(item=>item.id===product.id || item.slug===product.slug)) list.push(product);
  }
  localStorage.setItem(KEYS.products,JSON.stringify(list));
  if (updateTee) localStorage.setItem('sc_damn_gud_gallery_v1','1');
  localStorage.setItem('sc_kurti_price_v2','1');
  localStorage.setItem('sc_kurti_sizes_v1','1');
  for (const {product} of pending) localStorage.setItem('sc_sample_added_'+product.id,'1');
}

function renderSkincareFeedback(slug) {
  const snapshot=skincareSamples.find(row=>row.product.slug===slug)?.feedback;
  if (!snapshot) return;
  const {average,reviews,distribution,entries}=snapshot;
  const total=distribution.reduce((a,b)=>a+b,0);
  const host=document.createElement('div');
  host.id='meeshoFeedback';
  const date=new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeZone:'UTC'});
  host.innerHTML=`
    <small>Marketplace ratings · Excluded from SnapCart buyer ratings.</small>
    <div class="score-block">
      <div><strong>${average.toFixed(1)} ★</strong><small>${total.toLocaleString('en-IN')} ratings<br>${reviews} marketplace reviews</small></div>
      <div>${distribution.map((count,i)=>`<div class="score-line">${5-i}<progress aria-label="${5-i} stars" max="${total}" value="${count}"></progress>${count}</div>`).join('')}</div>
    </div>
    <p>Two marketplace review summaries</p>
    <small>These purchases have not been verified by SnapCart.</small>
    <div class="market-list">${entries.map(([author,stars,posted,summary])=>`
      <article class="market-entry">
        <header><strong>${esc(author)}</strong><b>${stars} ★</b></header>
        <small>Marketplace review · <time datetime="${posted}">${date.format(new Date(posted))}</time></small>
        <p>${esc(summary)}</p>
      </article>`).join('')}</div>`;
  document.getElementById('pdpReviewsSection').append(host);
}
