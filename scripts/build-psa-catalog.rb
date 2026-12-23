require 'fileutils'
require 'json'
require 'yaml'

# Exact model routes confirmed on B78 Phase 2. VCI's selector was corroborated on the wire.
B78_PHASE2_IDENTIFICATION_ROUTES = {
  'EMF_DGT_LVDS_BD' => { requestId: '743', responseId: '643' },
  'VCI' => { requestId: '6C8', responseId: '628', extendedAddress: '48' },
}.freeze
# B78 FAMILY routes corroborated by the matching PSA-RE UDS model records.
B78_PHASE2_GPC_ROUTES = {
  'CDPL_UDS_HELLA' => ['730', '710', '70'],
  'RAIN_LIGHT_UDS' => ['730', '710', '70'],
  'MOTEV_UDS' => ['730', '710', '71'],
  'MOTED_UDS' => ['730', '710', '72'],
  'PADDGO_INERGY' => ['731', '711', '41'],
  'BAAST' => ['732', '712', '7A'],
  'BPGA2010' => ['731', '711', '75'],
}.freeze
# These routes have a documented UDS fault read. Keep other live operations restricted.
B78_PHASE2_RESTRICTED_DTC_MODELS = %w[EMF_DGT_LVDS_BD CDPL_UDS_HELLA RAIN_LIGHT_UDS MOTED_UDS MOTEV_UDS PADDGO_INERGY].freeze
# The B78-specific EDC17C60 references live in the AEE2004 model record.
B78_PHASE2_EDC17C60 = 'diag/AEE2004.ev/CMM/EDC17C60'.freeze
# Hardware reference independently documented for a B78 CIROCCO. See DECISIONS.md.
B78_PHASE2_CIROCCO_REFERENCE = '9813590280'.freeze

# Additional socket routes matched to the exact vehicle and PSA-RE model.
# Each row gives the source, CAN pair and either a KWP dialogue or a UDS selector.
ADDITIONAL_SCAN_ROUTES = {
  ['B0', 'all'] => {
    'CMM' => [['TOYOTA.full', 'HDI_SID805', '6A8', '688', 'IS', 'HS.IS']]
  },
  ['B7', 'all'] => {
    'ADDGO' => [['AEE2004.ev', 'PADDGO_E5', '6C1', '601', 'HAB'],
                ['AEE2004.ev', 'PADDGO_TI_E6', '6C1', '601', 'HAB']],
    'AFS' => [['AEE2010.full', 'BEMP', '6B7', '697', 'IS'], ['AEE2010.full', 'LADCT', '6B7', '697', 'IS']],
    'BDM_C' => [['AEE2004.full', 'BDMC', '76E', '66E', 'HAB']],
    'BPGA' => [['AEE2010.full', 'BPGA2010', '731', '711', '75']],
    'BSTL' => [['AEE2004.full', 'AFIL', '762', '662', 'HAB']],
    'CDPL' => [['AEE2010.full', 'RAIN_LIGHT_UDS', '730', '710', '70']],
    'DAE' => [['AEE2004.full', 'GEP', '6B5', '695', 'IS']],
    'DSG' => [['AEE2004.ev', 'DSG_UDS', '6AF', '68F']],
    'IDVR' => [['AEE2004.ev', 'IDVR', '763', '663', 'HAB']],
    'MAE' => [['AEE2004.full', 'MAE', '75E', '65E', 'HAB']],
    'TNB' => [['AEE2010.ev', 'TNB_2010', '730', '710', '73']]
  }
}.freeze

# DSD RECO/MNEMORECO discriminators, with payload offsets checked against the pinned PSA-RE layouts.
B78_PHASE2_WIPER_EVIDENCE = {
  request: '22D400', bits: '1.7-1.0',
  values: { 'B78_V1' => '01', 'B78_V2' => '02', 'B78_V3' => '01', 'B78_V4' => '02',
            'B78_V5' => '01', 'B78_V6' => '02' }
}.freeze
B78_PHASE2_VARIANT_EVIDENCE = {
  'BSI2010_EV' => {
    request: '22F080', bits: '8.7-12.0',
    values: {
      'B78_V1' => '9807682780', 'B78_V2' => '9813868480', 'B78_V3' => '9816228480', 'B78_V4' => '9816238580',
      'B78_V5' => '9807682780', 'B78_V6' => '9816229880', 'B78_V7' => '9816228480', 'B78_V8' => '9816238580',
      'B78_V9' => '9819851380', 'B78_V10' => '9819851480', 'B78_V11' => '9819854480', 'B78_V12' => '9816238480',
      'B78_V13' => '9830707980', 'B78_V14' => '9830707880', 'B78_V15' => '9830707780', 'B78_V16' => '9822746080',
      'B78_V17' => '9822746280', 'B78_V18' => '9822746380', 'B78_V19' => '9830806480'
    }
  },
  'DMTR_DTC3B' => {
    request: '21FE', bits: '12.7-13.0',
    values: { 'B78_V1' => '06E4', 'B78_V2' => '06E4', 'B78_V3' => '06D3', 'B78_V4' => '06E4' }
  },
  'MOTED_UDS' => B78_PHASE2_WIPER_EVIDENCE,
  'MOTEV_UDS' => B78_PHASE2_WIPER_EVIDENCE
}.freeze

root, revision = ARGV
abort 'Usage: ruby scripts/build-psa-catalog.rb PSA_RE_CHECKOUT COMMIT_SHA' unless
  root && revision&.match?(/\A[0-9a-f]{40}\z/)
if File.exist?(File.join(root, '.git'))
  actual_revision = IO.popen(['git', '-C', root, 'rev-parse', 'HEAD'], &:read).strip
  abort 'The PSA-RE checkout does not match the requested commit.' unless actual_revision == revision
end

def english(value)
  value.is_a?(Hash) ? value['en'] : value
end

def load_yaml(path)
  YAML.safe_load(File.read(path), aliases: true)
end

def fields_for(data)
  return [] unless data['params'].is_a?(Hash)

  data['params'].map do |name, param|
    next unless param.is_a?(Hash) && param['bits'].is_a?(String)

    field = {
      key: name,
      name: english(param['display_name']) || name.tr('_', ' ').capitalize,
      bits: param['bits'], type: param['type']
    }
    %w[byte_order invalid unused mux mux_selector].each do |key|
      field[key] = param[key] if param.key?(key)
    end
    %w[factor offset].each { |key| field[key] = param[key] if param[key].is_a?(Numeric) }
    field[:unit] = param['units'] if param['units'].is_a?(String)
    if param['values'].is_a?(Hash)
      values = param['values'].map do |value, label|
        next unless value.is_a?(Integer)

        text = english(label)
        if label.is_a?(Hash) && label['unused'] == true
          [value, { label: text, unused: true }]
        elsif text.is_a?(String)
          [value, text]
        end
      end.compact.to_h
      field[:values] = values unless values.empty?
    end
    field
  end.compact
end

def model_for(directory, source, addresses, bus: nil)
  definition = load_yaml(File.join(directory, 'ecu.yml'))
  return unless definition.is_a?(Hash) && definition['addressing'].is_a?(Array) && definition['services'].is_a?(Array)

  services = definition['services']
  probe = definition.dig('identification', 'request').to_s.delete(' ').upcase
  targets = definition.fetch('addressing', []).select do |address|
    expected = address['protocol'] == 'UDS' ? /\A22[0-9A-F]{4}\z/ : /\A21[0-9A-F]{2}\z/
    %w[UDS KWP-PSA2000 KWP2000].include?(address['protocol']) &&
      address['transport'] == 'can-tp' && address['bus'] == bus &&
      address.values_at('request_id', 'response_id').all? { |id| id.is_a?(Integer) && id.between?(0x100, 0x7ff) } &&
      probe.match?(expected) && probe != '22F190' && services.include?(probe[0, 2].to_i(16))
  end
  target = if addresses
    targets.find { |address| address.values_at('request_id', 'response_id') == addresses }
  elsif targets.one?
    targets.first
  end
  return unless target

  protocol = target['protocol']
  uds = protocol == 'UDS'
  field_path, id_key, prefix = uds ? %w[dids did 22] : %w[lids lid 21]
  parameters = Dir.glob(File.join(directory, field_path, '*.yml')).sort.map do |path|
    entry = load_yaml(path)
    next unless entry.is_a?(Hash)

    id = entry[id_key]
    next unless id.is_a?(Integer) && id.between?(0, uds ? 0xffff : 0xff) &&
      %w[read read-write].include?(entry['access'])
    service = prefix.to_i(16)
    next unless services.include?(service) && (entry['service'].nil? || entry['service'] == service)

    length = entry['length']
    {
      id: format(uds ? '%04X' : '%02X', id),
      name: english(entry['display_name']) || entry['name'],
      source: "#{field_path}/#{File.basename(path)}",
      access: ('read-write' if entry['access'] == 'read-write'),
      kind: entry['kind'], length: length.is_a?(Integer) && length.positive? ? length : nil,
      variants: entry['variants'], session: entry['session'].is_a?(Integer) ? format('%02X', entry['session']) : nil,
      alternatives: Array(entry['alternatives']).select { |layout| layout.is_a?(Hash) }.map do |layout|
        alternative = { variants: layout['variants'] }.compact
        alternative[:access] = 'write' if layout['access'] == 'write'
        alternative[:length] = layout['length'] if layout.key?('length')
        alternative[:fields] = fields_for(layout) if layout.key?('params')
        alternative[:mapped] = !layout['mapped'].nil? if layout.key?('mapped') || layout.key?('params')
        alternative
      end.then { |layouts| layouts unless layouts.empty? },
      mapped: (true if entry['mapped']),
      fields: fields_for(entry)
    }.compact
  end.compact
  parameters.sort_by! { |parameter| [parameter[:kind] == 'live' ? 0 : 1, parameter[:name].to_s] }
  dtcs_file = File.join(directory, 'dtcs.yml')
  descriptions = if File.file?(dtcs_file)
    load_yaml(dtcs_file).map do |code, item|
      next unless code.is_a?(String) && code.match?(/\A[PCBU][0-3][0-9A-F]{3}\z/) && item.is_a?(Hash)

      description = english(item['display_name'])
      [code, description] if description.is_a?(String)
    end.compact.to_h
  else
    {}
  end
  read_dtcs = uds ? services.include?(0x19) : protocol == 'KWP-PSA2000' && services.include?(0x17)
  sessions = definition.fetch('sessions', {}).transform_values { |label| english(label) }
  identification = definition['identification']
  variants = definition.fetch('variants', {}).transform_values { |variant| variant.slice('parts', 'cars') }
  {
    name: english(definition['display_name']), source: "#{source}/ecu.yml",
    services: services.map { |service| format('%02X', service) },
    sessions: sessions.transform_keys { |id| format('%02X', id) },
    identification: { request: probe, bits: identification['part_number'], note: english(identification['comment']) },
    variants: variants,
    protocol: protocol, requestId: format('%03X', target['request_id']),
    responseId: format('%03X', target['response_id']), probe: probe,
    parameters: parameters, readDtcs: read_dtcs,
    clearDtcs: read_dtcs && services.include?(0x14), dtcs: descriptions
  }
end

def architecture_chain(architectures, architecture)
  family, variant = architecture.split('.')
  chain = []
  while variant
    chain << "#{family}.#{variant}"
    variant = architectures.fetch(family).fetch(variant)['parent']
  end
  chain
end

def resolve_model(root, chain, node, name)
  path = chain.map { |arch| "diag/#{arch}/#{node}/#{name}" }.find do |candidate|
    File.file?(File.join(root, candidate, 'ecu.yml'))
  end
  return path if path

  family = chain.first.split('.').first
  siblings = Dir.glob(File.join(root, 'diag', "#{family}.*", node, name, 'ecu.yml'))
  # Use a unique sibling record only for an explicitly listed model.
  File.dirname(siblings.first).delete_prefix(File.join(root, '')) if siblings.length == 1
end

def build_variant(root, architectures, models, definitions, project, version, id, label, established_profile: false)
  architecture = version.fetch('architecture')
  chain = architecture_chain(architectures, architecture)
  bus = chain.lazy.map do |entry|
    architectures.dig(*entry.split('.'), 'networks', 'HS', 'IS')
  end.find(&:itself)
  scan_enabled = bus&.values_at('protocol', 'bitrate') == ['CAN', 500]
  abort "Unexpected CAN bus for #{architecture}" if established_profile && !scan_enabled

  nodes = chain.reverse_each.each_with_object({}) do |entry, merged|
    path = File.join(root, 'nodes', "#{entry}.yml")
    merged.merge!(load_yaml(path)) if File.file?(path)
  end
  network_nodes = version.fetch('nodes', {})
  model_names_by_node = version.fetch('ecu_models', {})
  node_ids = network_nodes.values.flatten.uniq
  node_ids |= model_names_by_node.keys unless established_profile
  b78_phase2 = established_profile && id == 'phase2' && architecture == 'AEE2010.ev'
  ecus = node_ids.map do |node|
    details = nodes.fetch(node, {})
    addresses = details.fetch('diag', {}).values_at('request_id', 'response_id')
    networks = network_nodes.keys.select { |network| network_nodes[network].include?(node) }
    model_names = model_names_by_node.fetch(node, [])
    additional = ADDITIONAL_SCAN_ROUTES.fetch([project, id], {}).fetch(node, []).to_h { |entry| [entry[1], entry] }
    routes = []
    model_names.each do |name|
      if additional.key?(name)
        source_architecture, _, request, response, mode, source_bus = additional.fetch(name)
        path = "diag/#{source_architecture}/#{node}/#{name}"
        directory = File.join(root, path)
        parts = load_yaml(File.join(directory, 'ecu.yml'))
        definition = model_for(directory, path, [request.to_i(16), response.to_i(16)], bus: source_bus)
        kwp = %w[IS HAB].include?(mode)
        unless definition && Array(parts['cars']).include?(project) && definition[:protocol] == (kwp ? 'KWP-PSA2000' : 'UDS')
          abort "Unverified supplementary scan route for #{project}/#{node}/#{name}"
        end
        models[path] ||= definition
        link = { name: name, key: path, scanRouteVersion: 8, clearDtcs: false, requiresIdentification: true }
        link[kwp ? :kwpSession : :extendedScanAddress] = mode if mode
        link[:previousNormalAddress] = true if project == 'B7' && node == 'BPGA'
        routes << link
        next
      end
      next unless scan_enabled && !networks.empty? &&
                  addresses.all? { |address| address.is_a?(Integer) && address.between?(0x100, 0x7ff) }

      verified_edc = b78_phase2 && node == 'CMM' && name == 'EDC17C60'
      path = verified_edc ? B78_PHASE2_EDC17C60 : resolve_model(root, chain, node, name)
      next unless path

      directory = File.join(root, path)
      model = definitions.fetch([path, addresses]) do |cache_key|
        definitions[cache_key] = model_for(directory, path, addresses)
      end
      gpc_route = b78_phase2 && B78_PHASE2_GPC_ROUTES[name]
      variant_evidence = b78_phase2 && B78_PHASE2_VARIANT_EVIDENCE[name]
      if gpc_route
        request_id, response_id, selector = gpc_route
        definition = model || model_for(directory, path, [request_id.to_i(16), response_id.to_i(16)])
        if definition && definition.values_at(:requestId, :responseId, :protocol, :probe) ==
                         [request_id, response_id, 'UDS', '22F080']
          models[path] = definition
          display_model = name == 'RAIN_LIGHT_UDS' ? 'PLUIE_LUMINOSITE_UDS' : name
          link = { name: display_model, key: path, extendedScanAddress: selector }
          link[:faultReadOnIdentificationRoute] = true if definition[:readDtcs] && B78_PHASE2_RESTRICTED_DTC_MODELS.include?(name)
          link[:variantEvidence] = variant_evidence if variant_evidence
          unless model
            link.merge!(scanRouteVersion: 4, nodeRequestId: format('%03X', addresses[0]),
                        nodeResponseId: format('%03X', addresses[1]))
          end
          link[:scanRouteVersion] = 6 if name == 'RAIN_LIGHT_UDS'
          routes << link
          next
        end
      end
      if model
        if verified_edc
          next unless model[:protocol] == 'UDS' && model[:identification][:request] == '22F0FE' &&
                      model[:variants].values.any? { |variant| Array(variant['cars']).include?('B78') }

          model = model.merge(scanRouteVersion: 3, requiresIdentification: true, clearDtcs: false)
        end
        link = { name: name, key: path }
        if !established_profile
          # A shared definition may carry a vehicle-specific override. Keep that route scoped to its original profile.
          shared = models[path]
          route_fields = %i[requestId responseId protocol probe]
          next if shared && (shared[:scanRouteVersion] || shared.values_at(*route_fields) != model.values_at(*route_fields))

          link.merge!(scanRouteVersion: 7, clearDtcs: false)
        end
        if model[:protocol] == 'KWP-PSA2000'
          next unless established_profile || (networks - %w[HS LS LIN]).empty?

          session = networks == ['HS'] ? 'IS' : 'HAB'
          if established_profile
            previous = models.dig(path, :kwpSession)
            abort "Conflicting KWP session for #{path}" if previous && previous != session

            model = model.merge(kwpSession: session)
          else
            link[:kwpSession] = session
          end
        end
        models[path] ||= model
        link[:variantEvidence] = variant_evidence if variant_evidence
        if b78_phase2 && node == 'CMB' && name == 'CIROCCO'
          link[:equipmentReference] = B78_PHASE2_CIROCCO_REFERENCE
        end
        routes << link
      elsif b78_phase2 && B78_PHASE2_IDENTIFICATION_ROUTES.key?(name)
        reference = model_for(directory, path, nil)
        next unless reference

        link = { name: name, key: path, nodeRequestId: format('%03X', addresses[0]),
                 nodeResponseId: format('%03X', addresses[1]) }
        verified = B78_PHASE2_IDENTIFICATION_ROUTES[name]
        next unless reference.values_at(:requestId, :responseId) == verified.values_at(:requestId, :responseId)

        link[:faultReadOnIdentificationRoute] = true if reference[:readDtcs] && B78_PHASE2_RESTRICTED_DTC_MODELS.include?(name)
        models[path] = reference.merge(verified).merge(scanRouteVersion: 2, identificationOnly: true,
          readDtcs: link[:faultReadOnIdentificationRoute] == true, clearDtcs: false)
        routes << link
      end
    end
    {
      id: node, name: english(details['name']) || node,
      networks: networks,
      optional: version.fetch('optional_nodes', []).include?(node),
      modelNames: (model_names + routes.map { |route| route[:name] }).uniq, models: routes
    }.compact
  end
  scan_available = ecus.any? { |ecu| !ecu[:models].empty? }
  {
    id: id, label: label, architecture: architecture, years: version['years'],
    scanAvailable: scan_available,
    scanUnavailableReason: (scan_enabled ? 'no-routes' : 'unsupported-network' unless scan_available), ecus: ecus
  }.compact
end

BRAND_NAMES = {
  'citroen' => 'Citroën', 'ds' => 'DS', 'peugeot' => 'Peugeot', 'opel' => 'Opel',
  'vauxhall' => 'Vauxhall', 'fiat' => 'Fiat', 'toyota' => 'Toyota', 'mitsubishi' => 'Mitsubishi',
  'dongfeng' => 'Dongfeng', 'lancia' => 'Lancia', 'naza' => 'Naza'
}.freeze

def display_vehicle(name)
  brand, model = name.split(' ', 2)
  [BRAND_NAMES.fetch(brand.downcase, brand), model].compact.join(' ')
end

def display_variant(id)
  return 'All versions' if id == 'all'

  id.tr('_', ' ').sub(/phase(?=\d)/, 'phase ').capitalize
end

architectures = load_yaml(File.join(root, 'architectures.yml'))
models = {}
definitions = {}
established_profiles = {
  'B5' => ['B58', 'Citroën C4 Picasso I / Grand C4 Picasso', { 'picasso' => 'Picasso' }],
  'B7' => ['B7', 'Citroën C4 II', { 'all' => 'All versions' }],
  'B78' => ['B78', 'Citroën C4 Picasso II / Grand Picasso / SpaceTourer',
            { 'phase1' => 'Phase 1', 'phase1_eco' => 'Phase 1 (Eco, provisional in PSA-RE)', 'phase2' => 'Phase 2' }]
}
vehicle_files = Dir.glob(File.join(root, 'cars', '*.yml')).sort_by do |file|
  [established_profiles.key?(File.basename(file, '.yml')) ? 0 : 1, file]
end
vehicles = vehicle_files.flat_map do |file|
  project = File.basename(file, '.yml')
  source = "cars/#{project}.yml"
  car = load_yaml(file)
  codes = car.fetch('codes')
  variants = car.fetch('versions').dup
  entries = []
  if established_profiles.key?(project)
    code, name, scan_variants = established_profiles.fetch(project)
    aliases = project == 'B5' ? { code => codes.fetch(code) } : codes
    entries << {
      code: code, name: name, aliases: aliases.values.flatten.map { |alias_name| display_vehicle(alias_name) }.uniq,
      projectCodes: aliases.keys, source: source,
      variants: scan_variants.map do |id, label|
        build_variant(root, architectures, models, definitions, project, variants.delete(id), id, label, established_profile: true)
      end
    }
    codes = codes.reject { |key, _| key == code } if project == 'B5'
  end
  unless variants.empty?
    names = codes.values.flatten.map { |name| display_vehicle(name) }.uniq
    entries << {
      code: project, name: names.first, aliases: names, projectCodes: codes.keys, source: source,
      variants: variants.map do |id, version|
        build_variant(root, architectures, models, definitions, project, version, id, display_variant(id))
      end
    }
  end
  entries
end.sort_by { |vehicle| [vehicle[:name].downcase, vehicle[:code]] }

models.compact!
output = File.expand_path('../dist/psa', __dir__)
File.write(File.join(output, 'catalog.json'), JSON.generate({ revision: revision, vehicles: vehicles, models: models }) + "\n")
FileUtils.cp(File.join(root, 'LICENCE'), File.join(output, 'LICENSE.txt'))
warn "Bundled #{vehicles.size} vehicle groups, #{vehicles.sum { |vehicle| vehicle[:variants].length }} variants, and #{models.size} diagnostic definitions."
