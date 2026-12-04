-- Supplier taxonomy: retain all original category/product IDs and publication states.
BEGIN;
INSERT INTO public.product_categories (slug, name, name_en, sort_order, is_active)
VALUES
  ('abida-food', '食品', 'Food', 0, EXISTS (SELECT 1 FROM public.product_categories WHERE slug IN ('abida-snacks','abida-beverages','abida-alcohol','abida-instant-food') AND is_active)),
  ('abida-daily-goods', '日用百货', 'Daily goods', 1, EXISTS (SELECT 1 FROM public.product_categories WHERE slug IN ('abida-personal-care','abida-stationery-toys') AND is_active))
ON CONFLICT (slug) DO NOTHING;

UPDATE public.product_categories c SET parent_id = root.id
FROM public.product_categories root
WHERE c.parent_id IS NULL AND (
  (root.slug = 'abida-food' AND c.slug IN ('abida-snacks','abida-beverages','abida-alcohol','abida-instant-food')) OR
  (root.slug = 'abida-daily-goods' AND c.slug IN ('abida-personal-care','abida-stationery-toys'))
);

INSERT INTO public.product_categories (parent_id, slug, name, name_en, sort_order, is_active)
SELECT parent.id, v.slug, v.name, v.name_en, v.sort_order, parent.is_active
FROM (VALUES
  ('abida-snacks', 'abida-snacks-vegetarian', '素食休闲', 'Vegetarian snacks', 0),
  ('abida-snacks', 'abida-snacks-vegetarian-spicy', '素食麻辣', 'Spicy vegetarian snacks', 1),
  ('abida-snacks', 'abida-snacks-meat', '肉食休闲', 'Meat snacks', 2),
  ('abida-snacks', 'abida-snacks-meat-spicy', '肉食麻辣', 'Spicy meat snacks', 3),
  ('abida-snacks', 'abida-snacks-puffed', '膨化食品', 'Puffed snacks', 4),
  ('abida-snacks', 'abida-snacks-bakery', '面包蛋糕', 'Bread and cakes', 5),
  ('abida-snacks', 'abida-snacks-candy', '包装糖果', 'Packaged candy', 6),
  ('abida-snacks', 'abida-snacks-gum', '口香糖类', 'Chewing gum', 7),
  ('abida-snacks', 'abida-snacks-jelly', '果冻类', 'Jelly', 8),
  ('abida-snacks', 'abida-snacks-biscuits', '饼干', 'Biscuits', 9),
  ('abida-snacks', 'abida-snacks-chocolate', '巧克力', 'Chocolate', 10),
  ('abida-snacks', 'abida-snacks-checkout', '收银台小食品', 'Checkout snacks', 11),
  ('abida-snacks', 'abida-snacks-small-packs', '单独小包装食品', 'Individual snack packs', 12),
  ('abida-snacks', 'abida-snacks-nuts', '坚果炒货', 'Nuts and roasted snacks', 13),
  ('abida-snacks', 'abida-snacks-betel', '槟榔类', 'Betel nut', 14),
  ('abida-beverages', 'abida-beverages-water', '饮用水', 'Drinking water', 0),
  ('abida-beverages', 'abida-beverages-other', '饮料杂类', 'Other beverages', 1),
  ('abida-beverages', 'abida-beverages-carbonated', '碳酸饮料', 'Carbonated drinks', 2),
  ('abida-beverages', 'abida-beverages-juice', '果汁饮料', 'Juice drinks', 3),
  ('abida-beverages', 'abida-beverages-functional', '功能饮料', 'Functional drinks', 4),
  ('abida-beverages', 'abida-beverages-tea', '茶饮料', 'Tea drinks', 5),
  ('abida-alcohol', 'abida-alcohol-boxed', '盒装白酒', 'Boxed baijiu', 0),
  ('abida-alcohol', 'abida-alcohol-premium', '高档白酒', 'Premium baijiu', 1),
  ('abida-alcohol', 'abida-alcohol-bottle', '裸瓶白酒', 'Unboxed baijiu', 2),
  ('abida-alcohol', 'abida-alcohol-health', '保健酒', 'Herbal liquor', 3),
  ('abida-alcohol', 'abida-alcohol-canned-beer', '厅装啤酒', 'Canned beer', 4),
  ('abida-alcohol', 'abida-alcohol-bottled-beer', '瓶装啤酒', 'Bottled beer', 5),
  ('abida-alcohol', 'abida-alcohol-wine', '葡萄酒', 'Wine', 6),
  ('abida-alcohol', 'abida-alcohol-imported-spirits', '进口洋酒', 'Imported spirits', 7),
  ('abida-alcohol', 'abida-alcohol-imported-beer', '进口啤酒', 'Imported beer', 8),
  ('abida-alcohol', 'abida-alcohol-cocktail', '鸡尾酒/果酒', 'Cocktails and fruit wine', 9),
  ('abida-instant-food', 'abida-instant-food-bag-noodles', '袋装方便面', 'Bagged instant noodles', 0),
  ('abida-instant-food', 'abida-instant-food-cup-noodles', '杯装方便面', 'Cup noodles', 1),
  ('abida-instant-food', 'abida-instant-food-bowl-noodles', '桶装方便面', 'Bowl noodles', 2),
  ('abida-instant-food', 'abida-instant-food-box-noodles', '盒装方便面', 'Boxed noodles', 3),
  ('abida-instant-food', 'abida-instant-food-other', '其他速食', 'Other instant food', 4),
  ('abida-instant-food', 'abida-instant-food-sausage', '火腿肠', 'Sausages', 5),
  ('abida-instant-food', 'abida-instant-food-canned', '罐头/甜酒', 'Canned food and sweet wine', 6),
  ('abida-instant-food', 'abida-instant-food-porridge', '八宝粥', 'Porridge', 7),
  ('abida-personal-care', 'abida-personal-care-soap', '香皂', 'Soap', 0),
  ('abida-personal-care', 'abida-personal-care-facial-cleanser', '洗面奶', 'Facial cleanser', 1),
  ('abida-personal-care', 'abida-personal-care-shampoo', '洗发水', 'Shampoo', 2),
  ('abida-personal-care', 'abida-personal-care-hair-care', '护发类', 'Hair care', 3),
  ('abida-personal-care', 'abida-personal-care-body-wash', '沐浴露', 'Body wash', 4),
  ('abida-personal-care', 'abida-personal-care-cream', '膏霜类', 'Creams', 5),
  ('abida-personal-care', 'abida-personal-care-razors', '剃须刀', 'Razors', 6),
  ('abida-personal-care', 'abida-personal-care-family-planning', '计生用品', 'Family planning', 7),
  ('abida-stationery-toys', 'abida-stationery-toys-sports', '娱乐文体', 'Recreation and sports', 0),
  ('abida-stationery-toys', 'abida-stationery-toys-stationery', '文具', 'Stationery', 1),
  ('abida-stationery-toys', 'abida-stationery-toys-toys', '玩具类', 'Toys', 2),
  ('abida-stationery-toys', 'abida-stationery-toys-games', '棋牌类', 'Board and card games', 3),
  ('abida-stationery-toys', 'abida-stationery-toys-adhesives', '胶类', 'Adhesives', 4)
) AS v(parent_slug, slug, name, name_en, sort_order)
JOIN public.product_categories parent ON parent.slug = v.parent_slug
ON CONFLICT (slug) DO NOTHING;

-- Exact supplier SKU mapping verified by selecting the four source subcategories.
-- Leave any independently recategorized product unchanged.
UPDATE public.products p SET category_id = child.id
FROM public.product_categories child, public.product_categories previous
WHERE child.slug = 'abida-snacks-vegetarian' AND previous.slug = 'abida-snacks'
  AND p.category_id = previous.id AND p.sku IN ('ABIDA-001789', 'ABIDA-092479', 'ABIDA-046848', 'ABIDA-124643', 'ABIDA-015331', 'ABIDA-194147', 'ABIDA-015376', 'ABIDA-067767', 'ABIDA-124642', 'ABIDA-190057', 'ABIDA-156351', 'ABIDA-156349', 'ABIDA-124644', 'ABIDA-156347', 'ABIDA-156348', 'ABIDA-124641', 'ABIDA-156350', 'ABIDA-060886', 'ABIDA-090190', 'ABIDA-124652', 'ABIDA-124651', 'ABIDA-182782', 'ABIDA-182772', 'ABIDA-182778', 'ABIDA-180413', 'ABIDA-182775', 'ABIDA-160064', 'ABIDA-182770', 'ABIDA-180411', 'ABIDA-160065', 'ABIDA-118193', 'ABIDA-118191', 'ABIDA-182787', 'ABIDA-182788', 'ABIDA-182771', 'ABIDA-182768', 'ABIDA-130499', 'ABIDA-182777', 'ABIDA-182774', 'ABIDA-182781', 'ABIDA-008939', 'ABIDA-145463', 'ABIDA-203736', 'ABIDA-203737', 'ABIDA-203738', 'ABIDA-122456', 'ABIDA-015583', 'ABIDA-015581', 'ABIDA-002910', 'ABIDA-002751', 'ABIDA-007552', 'ABIDA-203563', 'ABIDA-203562', 'ABIDA-070556', 'ABIDA-194148', 'ABIDA-096529', 'ABIDA-070576', 'ABIDA-070575', 'ABIDA-015347', 'ABIDA-045334', 'ABIDA-041996', 'ABIDA-015349', 'ABIDA-045335', 'ABIDA-163972', 'ABIDA-096528', 'ABIDA-164520', 'ABIDA-201029', 'ABIDA-118726', 'ABIDA-203733', 'ABIDA-203732', 'ABIDA-203729', 'ABIDA-203731', 'ABIDA-203730', 'ABIDA-015589', 'ABIDA-201020', 'ABIDA-118069', 'ABIDA-120670', 'ABIDA-193718', 'ABIDA-189190', 'ABIDA-015315', 'ABIDA-038852', 'ABIDA-002546', 'ABIDA-015616', 'ABIDA-119633', 'ABIDA-201019', 'ABIDA-190176', 'ABIDA-104643', 'ABIDA-104642', 'ABIDA-015300', 'ABIDA-015301', 'ABIDA-015298', 'ABIDA-015299');

UPDATE public.products p SET category_id = child.id
FROM public.product_categories child, public.product_categories previous
WHERE child.slug = 'abida-snacks-vegetarian-spicy' AND previous.slug = 'abida-snacks'
  AND p.category_id = previous.id AND p.sku IN ('ABIDA-174001', 'ABIDA-193722', 'ABIDA-193723', 'ABIDA-147191', 'ABIDA-198972', 'ABIDA-198970', 'ABIDA-198971', 'ABIDA-179587', 'ABIDA-197628', 'ABIDA-201027', 'ABIDA-199544', 'ABIDA-159941', 'ABIDA-159940', 'ABIDA-132540', 'ABIDA-132539', 'ABIDA-097631', 'ABIDA-094842', 'ABIDA-094841', 'ABIDA-000220', 'ABIDA-133179', 'ABIDA-133180', 'ABIDA-200316', 'ABIDA-137990', 'ABIDA-157194', 'ABIDA-193725', 'ABIDA-165915', 'ABIDA-165914', 'ABIDA-207786', 'ABIDA-207784', 'ABIDA-207787', 'ABIDA-207785', 'ABIDA-190182', 'ABIDA-190183', 'ABIDA-125325', 'ABIDA-205693', 'ABIDA-205694', 'ABIDA-205695', 'ABIDA-203565', 'ABIDA-203564', 'ABIDA-112123', 'ABIDA-112124', 'ABIDA-163492', 'ABIDA-112125', 'ABIDA-165018', 'ABIDA-158481', 'ABIDA-132553', 'ABIDA-132555', 'ABIDA-145260', 'ABIDA-145261', 'ABIDA-082616', 'ABIDA-201023', 'ABIDA-086173', 'ABIDA-112890', 'ABIDA-112889', 'ABIDA-153687', 'ABIDA-129116', 'ABIDA-153688', 'ABIDA-156418', 'ABIDA-140997', 'ABIDA-205690', 'ABIDA-205689', 'ABIDA-205688', 'ABIDA-203560', 'ABIDA-203561', 'ABIDA-044002', 'ABIDA-119028', 'ABIDA-154864', 'ABIDA-146987', 'ABIDA-186840', 'ABIDA-015250', 'ABIDA-015266', 'ABIDA-015242', 'ABIDA-182950', 'ABIDA-193051', 'ABIDA-132558', 'ABIDA-108932', 'ABIDA-203572', 'ABIDA-203573', 'ABIDA-108930', 'ABIDA-156229', 'ABIDA-132544', 'ABIDA-132545', 'ABIDA-165020', 'ABIDA-201645', 'ABIDA-201644', 'ABIDA-195760', 'ABIDA-195759', 'ABIDA-156416', 'ABIDA-194934', 'ABIDA-005480', 'ABIDA-055398', 'ABIDA-055399', 'ABIDA-149693', 'ABIDA-149691', 'ABIDA-145484', 'ABIDA-190548', 'ABIDA-145481', 'ABIDA-190547', 'ABIDA-173174', 'ABIDA-187692', 'ABIDA-203323', 'ABIDA-172048', 'ABIDA-186426', 'ABIDA-183354', 'ABIDA-053362', 'ABIDA-106923', 'ABIDA-149517', 'ABIDA-149516', 'ABIDA-120665', 'ABIDA-064278', 'ABIDA-145262', 'ABIDA-145263', 'ABIDA-195117', 'ABIDA-205232', 'ABIDA-195122', 'ABIDA-205233', 'ABIDA-177852', 'ABIDA-203161', 'ABIDA-119057', 'ABIDA-129392', 'ABIDA-129391', 'ABIDA-129393', 'ABIDA-149956', 'ABIDA-005505', 'ABIDA-168415', 'ABIDA-198694', 'ABIDA-198695', 'ABIDA-198693', 'ABIDA-131411', 'ABIDA-190546', 'ABIDA-162774', 'ABIDA-190545', 'ABIDA-151219', 'ABIDA-200237', 'ABIDA-195754', 'ABIDA-197647', 'ABIDA-197646', 'ABIDA-183224', 'ABIDA-194937', 'ABIDA-194936', 'ABIDA-015224', 'ABIDA-017908', 'ABIDA-145804', 'ABIDA-040762', 'ABIDA-040761', 'ABIDA-192672', 'ABIDA-192666', 'ABIDA-124353', 'ABIDA-163303', 'ABIDA-137349', 'ABIDA-137350', 'ABIDA-192667', 'ABIDA-203635', 'ABIDA-090861', 'ABIDA-192117', 'ABIDA-128660', 'ABIDA-166263', 'ABIDA-049799', 'ABIDA-038657', 'ABIDA-188789', 'ABIDA-157707', 'ABIDA-157705', 'ABIDA-157706', 'ABIDA-157704', 'ABIDA-165034', 'ABIDA-159312', 'ABIDA-159310', 'ABIDA-151160', 'ABIDA-092935', 'ABIDA-119289', 'ABIDA-097588', 'ABIDA-039899', 'ABIDA-159105', 'ABIDA-159106', 'ABIDA-188790', 'ABIDA-173997', 'ABIDA-192671', 'ABIDA-154404', 'ABIDA-171050', 'ABIDA-171051', 'ABIDA-166265', 'ABIDA-020766', 'ABIDA-151221', 'ABIDA-121340', 'ABIDA-015289', 'ABIDA-015259', 'ABIDA-015258', 'ABIDA-015290', 'ABIDA-132560', 'ABIDA-139944', 'ABIDA-094209', 'ABIDA-163139', 'ABIDA-175493', 'ABIDA-203638', 'ABIDA-175492', 'ABIDA-059295', 'ABIDA-040817', 'ABIDA-046132', 'ABIDA-192876', 'ABIDA-192875', 'ABIDA-017930', 'ABIDA-017931', 'ABIDA-017932', 'ABIDA-063693', 'ABIDA-015254', 'ABIDA-015253', 'ABIDA-175575', 'ABIDA-096311', 'ABIDA-096310', 'ABIDA-192872', 'ABIDA-203640', 'ABIDA-203639', 'ABIDA-015218', 'ABIDA-070804', 'ABIDA-181431', 'ABIDA-175489', 'ABIDA-175491', 'ABIDA-195406', 'ABIDA-175490', 'ABIDA-201889', 'ABIDA-201890', 'ABIDA-092526', 'ABIDA-175573', 'ABIDA-140330', 'ABIDA-015227', 'ABIDA-175487', 'ABIDA-109839', 'ABIDA-040814', 'ABIDA-040818', 'ABIDA-203330', 'ABIDA-203026', 'ABIDA-175496', 'ABIDA-126405', 'ABIDA-192877', 'ABIDA-126404', 'ABIDA-192878', 'ABIDA-017927', 'ABIDA-192978', 'ABIDA-205692', 'ABIDA-203558', 'ABIDA-164560', 'ABIDA-164561', 'ABIDA-126540', 'ABIDA-015802', 'ABIDA-001921', 'ABIDA-192409', 'ABIDA-098193', 'ABIDA-069135', 'ABIDA-141137', 'ABIDA-108928', 'ABIDA-173996', 'ABIDA-132559', 'ABIDA-063496', 'ABIDA-063499', 'ABIDA-063497', 'ABIDA-201643', 'ABIDA-201642', 'ABIDA-195209', 'ABIDA-138869', 'ABIDA-108922', 'ABIDA-098521', 'ABIDA-166262', 'ABIDA-179113', 'ABIDA-108933', 'ABIDA-166269', 'ABIDA-108929', 'ABIDA-165920', 'ABIDA-063603', 'ABIDA-190074', 'ABIDA-164169', 'ABIDA-165220', 'ABIDA-192676', 'ABIDA-091721', 'ABIDA-053688', 'ABIDA-108931', 'ABIDA-132551', 'ABIDA-164498', 'ABIDA-171019', 'ABIDA-192674', 'ABIDA-165755', 'ABIDA-187896', 'ABIDA-193052', 'ABIDA-182952', 'ABIDA-195763', 'ABIDA-195762');

UPDATE public.products p SET category_id = child.id
FROM public.product_categories child, public.product_categories previous
WHERE child.slug = 'abida-snacks-meat' AND previous.slug = 'abida-snacks'
  AND p.category_id = previous.id AND p.sku IN ('ABIDA-067085', 'ABIDA-067089', 'ABIDA-067088', 'ABIDA-015573', 'ABIDA-015574', 'ABIDA-015572', 'ABIDA-015566', 'ABIDA-015567', 'ABIDA-154822', 'ABIDA-167939', 'ABIDA-167938', 'ABIDA-105847', 'ABIDA-164661', 'ABIDA-001453');

UPDATE public.products p SET category_id = child.id
FROM public.product_categories child, public.product_categories previous
WHERE child.slug = 'abida-snacks-meat-spicy' AND previous.slug = 'abida-snacks'
  AND p.category_id = previous.id AND p.sku IN ('ABIDA-001115', 'ABIDA-000814', 'ABIDA-144980', 'ABIDA-177861', 'ABIDA-136618', 'ABIDA-106668', 'ABIDA-106670', 'ABIDA-190178', 'ABIDA-197636', 'ABIDA-197637', 'ABIDA-130912', 'ABIDA-130911', 'ABIDA-130910', 'ABIDA-193092', 'ABIDA-096455', 'ABIDA-096456', 'ABIDA-201018', 'ABIDA-163967', 'ABIDA-163966', 'ABIDA-197626', 'ABIDA-091110', 'ABIDA-091109', 'ABIDA-176395', 'ABIDA-091111', 'ABIDA-191244', 'ABIDA-197627', 'ABIDA-176397', 'ABIDA-176396', 'ABIDA-111499', 'ABIDA-065901', 'ABIDA-048863', 'ABIDA-048862', 'ABIDA-114794', 'ABIDA-190053', 'ABIDA-190054', 'ABIDA-015074', 'ABIDA-015073', 'ABIDA-015088', 'ABIDA-073479', 'ABIDA-207783', 'ABIDA-207781', 'ABIDA-207782', 'ABIDA-127451', 'ABIDA-148862', 'ABIDA-160233', 'ABIDA-190177', 'ABIDA-129120', 'ABIDA-144971', 'ABIDA-201024', 'ABIDA-201025', 'ABIDA-201026', 'ABIDA-083023', 'ABIDA-189532', 'ABIDA-207293', 'ABIDA-207292', 'ABIDA-207291', 'ABIDA-154821', 'ABIDA-188181', 'ABIDA-188182', 'ABIDA-181010', 'ABIDA-188180', 'ABIDA-160059', 'ABIDA-182786', 'ABIDA-166961', 'ABIDA-150175', 'ABIDA-129111', 'ABIDA-015126', 'ABIDA-112884', 'ABIDA-129113', 'ABIDA-129114', 'ABIDA-112888', 'ABIDA-112879', 'ABIDA-112880', 'ABIDA-015125', 'ABIDA-112886', 'ABIDA-161649', 'ABIDA-112887', 'ABIDA-129119', 'ABIDA-112882', 'ABIDA-112883', 'ABIDA-112881', 'ABIDA-015106', 'ABIDA-140847', 'ABIDA-140844', 'ABIDA-043322', 'ABIDA-190073', 'ABIDA-190072', 'ABIDA-064513', 'ABIDA-064512', 'ABIDA-129059', 'ABIDA-112367', 'ABIDA-146914', 'ABIDA-182951', 'ABIDA-135058', 'ABIDA-204451', 'ABIDA-015162', 'ABIDA-200445', 'ABIDA-200446', 'ABIDA-200443', 'ABIDA-200444', 'ABIDA-166177', 'ABIDA-166178', 'ABIDA-015161', 'ABIDA-165021', 'ABIDA-190179', 'ABIDA-190180', 'ABIDA-202015', 'ABIDA-206101', 'ABIDA-206102', 'ABIDA-149022', 'ABIDA-156338', 'ABIDA-105848', 'ABIDA-155339', 'ABIDA-155340', 'ABIDA-157251', 'ABIDA-092116', 'ABIDA-092115', 'ABIDA-081742', 'ABIDA-193434', 'ABIDA-193050', 'ABIDA-182949', 'ABIDA-203637', 'ABIDA-182948', 'ABIDA-166272', 'ABIDA-166273', 'ABIDA-119063', 'ABIDA-002538', 'ABIDA-144946', 'ABIDA-017906');
COMMIT;
