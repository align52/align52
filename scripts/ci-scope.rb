# Align52 checks compares each worker's result with this plan.
require 'json'
require 'open3'

module Scope
  CORE = %w[core win_core mac_core].freeze
  APP = %w[behavior board host smoke].freeze
  UI = (APP + %w[interface workspace_pages]).freeze
  ALL = (CORE + UI + %w[site mac_install win_install]).freeze

  def self.jobs_for(path)
    case path
    when %r{(?:^|/)(?:[^/]*[.-]lock(?:b|\.[^/]+)?|npm-shrinkwrap\.json|lockfiles?/.*)\z}i,
         %r{(?:^|/)scripts/}, %r{^\.github/}
      ALL
    when 'site/install.ps1' then %w[site mac_install win_install]
    when 'site/install.sh' then %w[site mac_install]
    when %r{^site/} then %w[site]
    when %r{^ui/} then UI + %w[site]
    # The browser checks run the real fixture core. The site's frozen demo additionally
    # hashes the page protocol (scripts/render-site.cjs).
    when %r{^core/proto/} then CORE + UI + %w[site]
    # Settings reads the agent option's label and help directly from the Rust source.
    when %r{^core/src/agents/} then CORE + UI
    when %r{^core/} then CORE + APP
    when %r{^host/} then %w[host smoke]
    else ALL
    end
  end

  def self.base(event, ref, before, pr_base)
    return 'refs/remotes/origin/main' if event == 'push' && ref.start_with?('refs/heads/rebuild')
    sha = if event == 'push' && ref == 'refs/heads/main'
            before
          elsif event == 'pull_request'
            pr_base
          end
    sha if sha && sha.match?(/\A[0-9a-f]{40}\z/) && sha != '0' * 40
  end

  def self.plan(base, head)
    if base
      diff, status = Open3.capture2('git', 'diff', '--no-renames', '--name-only', '-z', base, head, '--')
      if status.success?
        paths = diff.b.split("\0")
        wanted = paths.flat_map { |path| jobs_for(path) }.uniq
        puts "#{paths.size} changed paths from #{base} to #{head}"
      end
    end
    warn 'No comparable base. Running all jobs.' unless wanted
    ALL.map { |job| [job, (wanted || ALL).include?(job)] }.to_h
  end

  def self.verify(needs)
    planner = needs.fetch('changes')
    raise 'Path planning did not succeed' unless planner.fetch('result') == 'success'
    plan = JSON.parse(planner.fetch('outputs').fetch('plan'))
    raise 'Unexpected dependencies' unless needs.keys.sort == (ALL + ['changes']).sort
    ALL.each do |job|
      expected = { true => 'success', false => 'skipped' }.fetch(plan.fetch(job))
      actual = needs.fetch(job).fetch('result')
      raise "#{job} was #{actual}, expected #{expected}" unless actual == expected
    end
  end
end

if $PROGRAM_NAME == __FILE__
  if ARGV.first == 'verify'
    Scope.verify(JSON.parse(ENV.fetch('NEEDS')))
  else
    base = Scope.base(ENV.fetch('GITHUB_EVENT_NAME'), ENV.fetch('GITHUB_REF'), ENV['BEFORE'], ENV['PR_BASE'])
    main = base == 'refs/remotes/origin/main'
    if main || (base && !system('git', 'cat-file', '-e', "#{base}^{commit}", err: File::NULL))
      refspec = main ? '+refs/heads/main:refs/remotes/origin/main' : base
      system('git', 'fetch', '--no-tags', '--depth=1', '--filter=blob:none', 'origin', refspec) || base = nil
    end
    plan = Scope.plan(base, ENV.fetch('GITHUB_SHA'))
    puts JSON.generate(plan)
    File.open(ENV.fetch('GITHUB_OUTPUT'), 'a') { |f| f.puts "plan=#{JSON.generate(plan)}" }
  end
end
